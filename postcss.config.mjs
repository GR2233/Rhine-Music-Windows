// Scale absolute UI text once at build time. Relative sizes inherit their
// parent's scale. Lyrics have a separate user-controlled size.
export default {
  plugins: [{
    postcssPlugin: 'rhine-ui-font-size',
    Once(root) {
      const file = root.source?.input.file?.split(/[\\/]/).pop() ?? ''
      if (!/^(music.*|quality-settings|responsive)\.css$/.test(file) || file.startsWith('music-lyric')) return
      root.walkDecls('font-size', decl => {
        if (!/^-?[\d.]+(?:px|vw|vh|vmin|vmax|cqw)$|^(clamp|min|max|calc)\(/.test(decl.value)) return
        decl.value = `calc(${decl.value} * var(--ui-font-scale, 1))`
      })
    },
  }],
}
