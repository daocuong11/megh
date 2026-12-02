#!/usr/bin/env bash
# Push a folder's history to its standalone repository:
#   docs       -> meghjs/meghjs.github.io main  (the site root: the latest release)
#   docs-next  -> meghjs/meghjs.github.io next  (the site's /next/: the coming release)
#   neovim     -> meghjs/megh.nvim              (editors/neovim, installed with lazy.nvim)
#
# The docs repo's deploy workflow builds both of its branches into one site:
# main at https://meghjs.github.io/ and next at https://meghjs.github.io/next/.
#
# The npm packages are no longer mirrored: they are versioned and published
# from this repository with Lerna (see README.md).
#
# Usage:
#   scripts/mirror.sh              mirror docs (run on main)
#   scripts/mirror.sh docs         same
#   scripts/mirror.sh docs-next    mirror docs/ of the newest release/x.y.z branch
#                                  (or NEXT_REF=release/0.8.0 scripts/mirror.sh docs-next)
#   scripts/mirror.sh neovim       mirror the Neovim plugin
#   scripts/mirror.sh docs neovim  both
#
# Pushes are fast-forward only: if the standalone repo has commits the
# monorepo does not, the push is rejected instead of overwriting them.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

prefix_of() {
  case "$1" in
    docs | docs-next) echo "docs" ;;
    neovim) echo "editors/neovim" ;;
    *) echo "Unknown target '$1' (expected docs, docs-next or neovim)" >&2; exit 1 ;;
  esac
}

remote_of() {
  case "$1" in
    docs | docs-next) echo "https://github.com/meghjs/meghjs.github.io.git" ;;
    neovim) echo "https://github.com/meghjs/megh.nvim.git" ;;
  esac
}

# The branch the target is pushed to in its repository.
branch_of() {
  case "$1" in
    docs-next) echo "next" ;;
    *) echo "main" ;;
  esac
}

# The commit whose folder is mirrored.
source_of() {
  case "$1" in
    docs)
      # The site root documents the latest release, so it only comes from main.
      local current
      current="$(git rev-parse --abbrev-ref HEAD)"
      if [ "$current" != main ]; then
        echo "docs: the site root is mirrored from main, but you are on $current." >&2
        echo "Switch to main, or mirror this branch to /next/ with: scripts/mirror.sh docs-next" >&2
        exit 1
      fi
      echo "HEAD"
      ;;
    docs-next)
      # The coming release: NEXT_REF, else the newest release/x.y.z branch.
      local ref="${NEXT_REF:-}"
      if [ -z "$ref" ]; then
        ref="$(git for-each-ref --sort=-version:refname --format='%(refname:short)' refs/heads/release/ |
          grep -E '^release/[0-9]+\.[0-9]+\.[0-9]+$' | head -1 || true)"
      fi
      if [ -z "$ref" ] || ! git rev-parse -q --verify "$ref^{commit}" >/dev/null; then
        echo "docs-next: no release/x.y.z branch found. Set NEXT_REF=release/0.8.0." >&2
        exit 1
      fi
      echo "$ref"
      ;;
    *) echo "HEAD" ;;
  esac
}

# The Neovim plugin ships a bundled language server built from
# editors/vscode/src. Refuse to mirror a committed bundle that is stale.
check_neovim() {
  local bundle="editors/neovim/server/megh-language-server.js"
  echo "==> neovim: checking $bundle is up to date"
  (cd editors/vscode && npm run --silent build:server >/dev/null)
  if ! git diff --quiet -- "$bundle"; then
    git checkout -- "$bundle"
    echo "$bundle is out of date. Run 'npm run build:server' in editors/vscode, commit it, then mirror again." >&2
    exit 1
  fi
}

mirror() {
  local target="$1" prefix remote branch source sha
  prefix="$(prefix_of "$target")"
  remote="$(remote_of "$target")"
  branch="$(branch_of "$target")"
  source="$(source_of "$target")"
  if [ "$target" = neovim ]; then check_neovim; fi
  echo "==> $target: splitting $prefix from $source"
  sha="$(git subtree split -q --prefix="$prefix" "$source")"
  echo "==> $target: pushing $sha to $remote $branch"
  git push "$remote" "$sha:refs/heads/$branch"
}

if [ "$#" -eq 0 ]; then
  set -- docs
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Note: uncommitted changes are not mirrored; only committed history is pushed." >&2
fi

for target in "$@"; do
  mirror "$target"
done
