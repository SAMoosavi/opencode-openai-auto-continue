# OpenAI Auto-Continue for OpenCode

Resume the same OpenCode session after an OpenAI rate limit, ChatGPT usage limit, or output cutoff. The plugin waits for the provider's reset time when one is available and backs off otherwise. It stops after 12 automatic continuations. Normal completions and billing quota errors do not trigger a prompt.

## Install

Requires **OpenCode V2**. Tested with OpenCode **2.6.6**.

```sh
opencode plugin add github:SAMoosavi/opencode-openai-auto-continue
opencode plugin list
```

Set `experimental.location_idle_timeout` to `false` in projects where you want long waits to work. Merge this into the project's `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "experimental": {
    "location_idle_timeout": false
  }
}
```

OpenCode can otherwise unload an idle project after 60 minutes. Keep the OpenCode server running while the plugin waits. Pending waits are cleared if the plugin unloads or the server restarts.

Select a model from the built-in `openai` provider and work as usual. A manual follow-up or model switch cancels a pending continuation.

## Uninstall

```sh
opencode plugin remove github:SAMoosavi/opencode-openai-auto-continue
```

Remove `location_idle_timeout` from your project configuration if you added it just for this plugin.
