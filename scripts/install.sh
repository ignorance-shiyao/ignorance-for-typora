#!/bin/zsh
# Theme -> ~/.config/Typora/Themes/ignorance (a copy; Typora scans themes only at launch, so restart it).
# Extensions -> ~/.config/Typora/Extensions/<id> (a symlink per folder in advanced/). Typora caches detail-view
# pages, so restart after changing slides/ files; other changes take Settings ▸ Extensions ▸ Reload.
# Remove both with --remove.
set -euo pipefail
ROOT="${0:A:h:h}"
"$ROOT/scripts/build-theme.sh" >/dev/null
link() {
  local src="$1" target="$2"
  if [[ "${REMOVE:-}" == 1 ]]; then
    [[ -L "$target" ]] && rm "$target" && echo "removed $target"
    return 0
  fi
  mkdir -p "${target:h}"
  if [[ -e "$target" && ! -L "$target" ]]; then
    echo "skip $target: a real folder exists there" >&2
    return 0
  fi
  ln -sfn "$src" "$target"
  echo "linked $target -> $src"
}
[[ "${1:-}" == "--remove" ]] && REMOVE=1
THEME="$HOME/.config/Typora/Themes/ignorance"
if [[ "${REMOVE:-}" == 1 ]]; then
  [[ -d "$THEME" ]] && rm -r "$THEME" && echo "removed $THEME"
else
  mkdir -p "${THEME:h}" && rm -rf "$THEME" && cp -R "$ROOT/theme/ignorance" "$THEME" && echo "copied theme to $THEME"
fi
for ext in "$ROOT"/advanced/*/; do
  link "${ext%/}" "$HOME/.config/Typora/Extensions/${ext:t}"
done
if [[ "${REMOVE:-}" != 1 ]]; then
  LEGACY_IDS=(
    ignorance.property-query
    ignorance.task-rollup
    ignorance.value-track
    ignorance.vault-search
    ignorance.backlinks
    ignorance.flashcards
    ignorance.vault
  )
  found_legacy=()
  for legacy in "${LEGACY_IDS[@]}"; do
    target="$HOME/.config/Typora/Extensions/$legacy"
    [[ -L "$target" || -e "$target" ]] && found_legacy+=("$target")
  done
  if (( ${#found_legacy[@]} > 0 )); then
    echo "notice: 检测到旧版独立扩展（已合并至 ignorance.workspace），未自动删除：" >&2
    for item in "${found_legacy[@]}"; do
      echo "  - $item" >&2
    done
    echo "请先核对设置并完成复习排期导入，再手动移除以上旧扩展，避免重复命令与扫描。" >&2
  fi
fi
