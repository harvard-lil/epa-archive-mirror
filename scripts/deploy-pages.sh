#!/bin/bash

set -eu

BRANCH="pages"
WORKTREE=".pages-worktree"
REMOTE="origin"

# Build site
npm run build

# Reset worktree from previous run
git worktree remove --force "$WORKTREE" 2>/dev/null || true
rm -rf "$WORKTREE"
git worktree prune
git branch -D "$BRANCH" 2>/dev/null || true

# Create isolated worktree with new pages branch
git worktree add --force --detach "$WORKTREE" HEAD
(
  cd "$WORKTREE"
  git checkout --orphan "$BRANCH"
  git rm -rf . >/dev/null 2>&1 || true
)

# Trailing slash is required to copy build contents to root
cp -R build/. "$WORKTREE/"

# Commit and force-push to deploy
(
  cd "$WORKTREE"
  git add -A -f
  git commit -q -m "Deploy $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  git push --force "$REMOTE" "$BRANCH"
)

# Clean up
git worktree remove --force "$WORKTREE"
git branch -D "$BRANCH" 2>/dev/null || true

echo "Successfully deployed to $REMOTE/$BRANCH"
