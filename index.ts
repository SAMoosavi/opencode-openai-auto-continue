import { Plugin } from "@opencode/plugin"
import { setTimeout as sleep } from "node:timers/promises"

const id = "openai-auto-continue"
const minute = 60_000
const maxContinuations = 12
const continuation =
  "Continue the original task from where you stopped. Use the existing work and conversation. If the task is complete or needs my input, stop and report that."

type Session = Awaited<ReturnType<Plugin.Context["session"]["get"]>>
type Failure = { type: string; retryAfterMs?: number; response?: { body: string } }

function waitTime(error: Failure, attempt: number) {
  if (error.type === "output-limit") return 1_000

  let details: { code?: string; type?: string; resets_at?: number; resets_in_seconds?: number } | undefined
  if (error.response) {
    try {
      const body = JSON.parse(error.response.body)
      details = body?.error ?? body?.response?.error ?? body
    } catch {
      // An HTTP error body can be plain text or HTML.
    }
  }
  const code = details?.code ?? details?.type
  if (code === "insufficient_quota" || code === "billing_hard_limit_reached") return

  const resetAt = typeof details?.resets_at === "number" ? details.resets_at * 1_000 - Date.now() : 0
  const resetsIn = typeof details?.resets_in_seconds === "number" ? details.resets_in_seconds * 1_000 : 0
  const hint = Math.max(error.retryAfterMs ?? 0, resetAt, resetsIn)
  if (!Number.isFinite(hint)) return

  const subscription =
    error.type === "provider.chatgpt-limit" ||
    code === "subscription_sharing_usage_limit_exceeded" ||
    code === "usage_limit_reached"
  if (error.type === "provider.chatgpt-workspace-limit") return hint > 0 ? hint + 1_000 : undefined
  if (!subscription && error.type !== "provider.rate-limit") return
  if (hint > 0) return hint + 1_000

  const initial = subscription ? 30 * minute : minute
  const maximum = subscription ? 240 * minute : 15 * minute
  return Math.min(initial * 2 ** attempt, maximum)
}

function isIdleFailure(session: Session) {
  return (
    session.outcome === "failed" &&
    session.time.idle !== undefined &&
    (session.time.busy ?? 0) <= session.time.idle &&
    session.time.archived === undefined &&
    !session.revert
  )
}

export default Plugin.define({
  id,
  setup(ctx) {
    const lifetime = new AbortController()
    const pending = new Map<string, AbortController>()

    const watch = async () => {
      for await (const event of ctx.event.subscribe({
        signal: lifetime.signal,
        types: [
          "session.execution.failed",
          "session.execution.started",
          "session.execution.interrupted",
          "session.inbox.enqueued",
          "session.model.selected",
          "session.agent.selected",
          "session.archived",
          "session.deleted",
          "session.moved",
          "session.revert.staged",
        ],
      })) {
        const { sessionID } = event.data
        if (event.type !== "session.execution.failed") {
          pending.get(sessionID)?.abort()
          pending.delete(sessionID)
          continue
        }

        const { error } = event.data
        if (pending.has(sessionID) || waitTime(error, 0) === undefined) continue

        const controller = new AbortController()
        const { signal } = controller
        const input = { sessionID }
        pending.set(sessionID, controller)
        const resume = async () => {
          const session = await ctx.session.get(input, { signal })
          if (
            session.parentID ||
            session.location.directory !== ctx.location.directory ||
            !isIdleFailure(session) ||
            (session.time.idle ?? 0) < event.created
          ) return

          const messages = await ctx.session.context(input, { signal })
          const assistant = messages.findLast((message) => message.type === "assistant")
          const user = messages.findLast((message) => message.type === "user")
          if (assistant?.model.providerID !== "openai" || !user) return

          const previous = user.metadata?.[id]
          const attempt = typeof previous === "number" && Number.isInteger(previous) && previous > 0 ? previous : 0
          if (attempt >= maxContinuations) return

          const delay = waitTime(error, attempt)
          if (delay === undefined) return
          const due = Date.now() + delay
          // Node timers overflow at about 25 days; a reset can be farther out.
          while (Date.now() < due) {
            await sleep(Math.min(due - Date.now(), 2_147_483_647), undefined, { signal, ref: false })
          }

          const current = await ctx.session.get(input, { signal })
          if (
            signal.aborted ||
            !isIdleFailure(current) ||
            current.location.directory !== ctx.location.directory ||
            current.time.idle !== session.time.idle ||
            current.time.updated !== session.time.updated
          ) return

          await ctx.session.prompt(
            { sessionID, text: continuation, delivery: "queue", metadata: { [id]: attempt + 1 } },
            { signal },
          )
        }

        void resume()
          .catch(() => {
            if (!signal.aborted) console.warn(`[${id}] Could not resume session ${sessionID}`)
          })
          .finally(() => {
            if (pending.get(sessionID) === controller) pending.delete(sessionID)
          })
      }
    }

    void watch().catch(() => {
      if (!lifetime.signal.aborted) console.warn(`[${id}] Session event subscription ended`)
    })
    return () => {
      lifetime.abort()
      for (const controller of pending.values()) controller.abort()
      pending.clear()
    }
  },
})
