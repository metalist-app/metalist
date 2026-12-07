# Local models: a later, narrow option

**Status:** Discussed with the maintainer 2026-12-07 and filed for after launch: not for the
first release, not scheduled. Revisit if paying customers ask for AI that never leaves their
computer. Nothing here is built. `docs/design/ai-providers.md` §7 ("No local models") stays
in force until this is agreed and built.

## The question

The maintainer, 2026-12-07: "for locally hosted instances, do you think we should give the
option for them to connect to local large language models?"

## Against, for launch

- **Untested models break MetaList's AI.** The chat's agent, tagging and summaries need
  strict structured answers and correct tool calls over large inputs (`ai-providers.md` §1:
  strict schemas, tool turns). Models small enough for a laptop are where those fail most,
  and a person can't tell "my model is weak" from "MetaList is broken". MetaList offers only
  models tested with its prompts (`ai-providers.md` §2, "No typed-in models").
- **Only one deployment could use it.** The hosted service can't reach a model on the
  person's computer (`ai-providers.md` §7). A self-hosted MetaList is usually a VPS with no
  GPU (`docs/ready-to-build/deployment-profiles.md`). Only `personal` (MetaList on one's own
  Mac or PC) is left.
- **It was built once and removed.** Ollama support (a runtime manager, model downloads,
  about 1,000 lines) came out on 2026-09-16 (`fd09d7fd`, "Remove Ollama support and
  simplify OpenAI configuration"; `docs/AI-SUMMARY.md`, "Ollama retired").
- **A launch customer would not miss it.** AI is optional, and the three providers cover
  those who want it.

## For

"My notes never leave my machine" is a strong promise for a private notes app. Some people
won't send notes to any cloud AI, however good the privacy filters are.

## The narrow form, if built

1. **One more provider, Local,** in AI Agent Settings ▸ Keys: the address of a model server
   the person already runs. Ollama and LM Studio both answer in OpenAI's API format, so the
   adapter is the OpenAI one with another base URL; MetaList starts, manages and downloads
   nothing (none of what `fd09d7fd` removed comes back).
2. **`personal` only, localhost only:** the address must be `localhost`, `127.0.0.1` or
   `[::1]`. Never offered on `hosted` or `self-hosted`.
3. **Marked untested:** the model's name is typed in, and the picker shows it as untested.
4. **Same boundary:** it goes through `PrivacyGuardedInference` like every provider. The
   cloud privacy rules matter less for it, but the exclusions (`@password`, `@secret`) stay.
5. **Provider-neutral:** features keep asking `ai_setup` whether an AI is set up, so the
   Set Up AI… line (`docs/ui/ai-chat.md`) counts Local too.

## Open (for the maintainer, when this is picked up)

- **Typed-in models.** Point 3 is an exception to "No typed-in models" (decided 2026-10-23,
  `ai-providers.md` §2): keep that rule and leave local models out, or allow this one
  labelled exception.
- **The catalog invariant.** `ai-providers.md` Invariant 5 says provider hosts, base URLs and
  model lists come only from the catalog. Point 1 needs a user-given base URL, limited to
  localhost.
- **What "works" means.** Without evals for the person's model, whether to run a short
  check when Local is saved (a structured answer and a tool call), and refuse to save a
  model that fails it.
