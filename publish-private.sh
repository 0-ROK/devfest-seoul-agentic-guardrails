#!/usr/bin/env bash
# Run deliberately after authenticating GitHub CLI, from the cloned workshop repository.
set -euo pipefail

if [[ "${1:-}" != "--create-private" || ! "${2:-}" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$ || $# -ne 2 ]]; then
  echo "Usage: bash publish-private.sh --create-private REPOSITORY_NAME" >&2
  exit 64
fi
repo_name=$2
for tool in git gh; do command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }; done
login=$(gh api --hostname github.com user --jq .login)
[[ "$login" =~ ^[a-zA-Z0-9-]+$ ]] || { echo 'GitHub login unavailable.' >&2; exit 1; }
full="$login/$repo_name"
bases=(main lab/01-contract lab/02-boundary)
heads=(lab/01-contract lab/02-boundary lab/03-evidence)
labels=("01 · 요구사항을 테스트로 고정" "02 · 서버 경계에서 가드레일 강제" "03 · 실행 증거로 승인")
descriptions=(01-contract 02-boundary 03-evidence)
git rev-parse --is-inside-work-tree >/dev/null
for branch in main "${heads[@]}"; do
  if ! git show-ref --verify --quiet "refs/heads/$branch"; then
    git branch "$branch" "refs/remotes/origin/$branch"
  fi
done
for i in 0 1 2; do
  git merge-base --is-ancestor "${bases[i]}" "${heads[i]}"
  git show "main:prs/${descriptions[i]}.md" >/dev/null
done

echo "Creating or resuming the private repository: $full"
if ! gh repo view "$full" --json nameWithOwner >/dev/null 2>&1; then
  gh repo create "$full" --private
fi
check_private() {
  [[ "$(gh repo view "$full" --json visibility --jq .visibility)" = PRIVATE ]] || {
    echo 'Refusing to upload to a non-private or unverifiable repository.' >&2; exit 1;
  }
}
check_private

url="https://github.com/$full.git"
git -c 'credential.helper=' -c 'credential.helper=!gh auth git-credential' push "$url"   refs/heads/main:refs/heads/main   refs/heads/lab/01-contract:refs/heads/lab/01-contract   refs/heads/lab/02-boundary:refs/heads/lab/02-boundary   refs/heads/lab/03-evidence:refs/heads/lab/03-evidence

for i in 0 1 2; do
  check_private
  existing=$(gh pr list --repo "$full" --state all --base "${bases[i]}" --head "${heads[i]}" --json url --jq '.[0].url // empty')
  if [[ -n "$existing" ]]; then
    printf '%s\n' "$existing"
  else
    git show "main:prs/${descriptions[i]}.md" | gh pr create --repo "$full"       --draft --base "${bases[i]}" --head "${heads[i]}" --title "${labels[i]}" --body-file -
  fi
done
gh repo view "$full" --json url,visibility
