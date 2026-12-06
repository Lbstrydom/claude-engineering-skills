---
description: 'Azure AI Foundry work profile: route-not-env-var availability gates, deployment as constructor state, endpoint and credential as one unit, embed provenance.'
applyTo: 'scripts/lib/provider-availability.mjs, scripts/lib/azure*.mjs, scripts/lib/azure/**, scripts/lib/embed-text.mjs, scripts/lib/openai-client.mjs, scripts/lib/anthropic-client.mjs, scripts/lib/brainstorm/**, tests/*azure*.test.mjs, tests/*provider*.test.mjs, tests/*embed*.test.mjs'
paths:
  - "scripts/lib/provider-availability.mjs"
  - "scripts/lib/azure*.mjs"
  - "scripts/lib/azure/**"
  - "scripts/lib/embed-text.mjs"
  - "scripts/lib/openai-client.mjs"
  - "scripts/lib/anthropic-client.mjs"
  - "scripts/lib/brainstorm/**"
  - "tests/*azure*.test.mjs"
  - "tests/*provider*.test.mjs"
  - "tests/*embed*.test.mjs"
---

# Azure AI Foundry work profile — path-scoped tripwires

Moved from `AGENTS.md` §Azure AI Foundry Work Profile (text verbatim), whose resident stub names the headline rule.
This file and `.github/instructions/azure-provider.instructions.md` are byte-identical twins (Claude Code reads the
first, the VS Code Copilot harness the second); `tests/path-scoped-instructions-twins.test.mjs` fails when they differ.

[azure-work-profile.md](../../docs/runbooks/azure-work-profile.md). **Opt-in only**: active only when `AZURE_OPENAI_ENDPOINT` is set; without it, clients and models are byte-identical to the public path. For any code reaching a provider:
- **An availability gate must ask whether a ROUTE exists, not whether a public env var is set.** An `OPENAI_API_KEY` check upstream of an Azure-aware seam is dead on Azure (tell: a failure with zero latency). One oracle, `lib/provider-availability.mjs`; `isClaudeAvailable()`, never `ANTHROPIC_API_KEY`. An omitted `azureRoute` ADOPTS the tenant's route; pass `azureRoute: null` only where an id means the public service. Tests spawning such a CLI scrub `AZURE_*`; /brainstorm's voices are `defaultProviders()`, never a constant.
- **The deployment is constructor state** (`AzureOpenAI({endpoint, deployment, apiVersion})`), never a concatenated path or a client shared across purposes.
- **Endpoint and credential are ONE unit**: `createAnthropicClient({azureRoute})`, never a bare `baseURL`; assert on the emitted request.
- **A deployment or resource switch is a DIFFERENT vector space**: provenance is `resolveEmbedProfile()`, and `arch:refresh` auto-promotes to a full re-embed.
