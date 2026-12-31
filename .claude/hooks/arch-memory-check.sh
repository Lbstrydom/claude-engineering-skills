#!/usr/bin/env bash
# .claude/hooks/arch-memory-check.sh
#
# Launcher only: the UserPromptSubmit hook is arch-memory-check.mjs beside this file.
# It stays because a consumer's own settings.json and an older checkout still name it,
# and the sync never deletes a hook.
#
# Never blocks a prompt: every path exits 0.

# `pwd -W` gives Git Bash a Windows path, which Node needs.
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && { pwd -W 2>/dev/null || pwd; })"
command -v node >/dev/null 2>&1 || exit 0
[[ -n "$dir" && -f "$dir/arch-memory-check.mjs" ]] || exit 0
node "$dir/arch-memory-check.mjs" "$@"
exit 0
