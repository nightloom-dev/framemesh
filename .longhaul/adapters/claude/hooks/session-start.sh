#!/bin/sh
# SessionStart (startup|resume|clear|compact): env for bd + lead context pack from files.
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0
[ -n "$CLAUDE_ENV_FILE" ] && scripts/hydrate env >> "$CLAUDE_ENV_FILE"
scripts/hydrate lead
exit 0
