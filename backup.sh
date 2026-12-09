#!/bin/bash
# One-command backup: saves all changes as a commit and pushes to GitHub.
# Usage: ./backup.sh            (auto message with date/time)
#        ./backup.sh "my note"  (your own message)
#
# What it does:
#   1. Commits any changes on the branch you are on (secrets are excluded by .gitignore)
#   2. Pushes that branch to GitHub
#   3. Updates the `backup` branch on GitHub to match, as a spare copy

set -e
cd "$(dirname "$0")"

branch=$(git rev-parse --abbrev-ref HEAD)
msg="${1:-Backup $(date '+%Y-%m-%d %H:%M')}"

if [ -n "$(git status --porcelain)" ]; then
  git add -A
  git commit -q -m "$msg"
  echo "Saved: $msg"
else
  echo "Nothing new to save."
fi

git push -u origin "$branch"

# Keep the spare `backup` branch in step (never overwrites history)
if [ "$branch" != "backup" ]; then
  git push origin "$branch:backup"
fi

echo "Backed up '$branch' to GitHub: $(git remote get-url origin)"
