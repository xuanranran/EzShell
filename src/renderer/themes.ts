import type { ITheme } from '@xterm/xterm'
import type { ImportedTheme } from '../shared/api'

function palette(background: string, foreground: string, selectionBackground: string, ansi: string): ITheme {
  const [black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite] =
    ansi.split(' ').map(color => '#' + color)
  return { background, foreground, cursor: foreground, cursorAccent: background, selectionBackground,
    black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan, brightWhite }
}

export const themes = {
  graphite: { label: '石墨黑', colors: palette('#0a0a0a', '#e7e7e7', '#654336', '0a0a0a ec7e83 a9d486 efc878 89baf9 db9ff1 8fdbd7 dddddd 767676 ff9fa3 c1ec9d ffe29d a3cbff eabcfb b7f6f1 ffffff') },
  paper: { label: '纸白', colors: palette('#f2eee7', '#252525', '#ddcbb9', '252525 a73238 2b683a 785417 234b9a 723683 1a676c 6d6864 635c57 b02f35 266332 805310 294d97 823090 12626b 363636') },
  classic: { label: '经典纯黑 · FinalShell 风格', colors: palette('#000000', '#eeeeee', '#3a4149', '000000 cc3333 16b84e e4bd31 3970df af45ca 27cace c6c6c6 747474 ff5656 43ed71 ffdf5d 6393ff f16ee9 50edf0 ffffff') },
  midnight: { label: '午夜蓝 · Termius 风格', colors: palette('#101625', '#dde8f8', '#2e4273', '141a29 ed7b8d 76d1aa e6bf75 7fa4ff b398f0 70cede c3cde0 65748e ff9aa7 9ce9c7 ffd895 a6bdff d0b6ff 99eafa f3f7ff') },
  termiusDark: { label: 'Termius Dark', colors: palette('#141729', '#21b568', '#1b6649', '343851 f24e50 008463 eca855 08639f c13282 2091f6 e2e3e8 8d91a5 ff7375 3ed7be fdc47d 6ba0c3 ff7dc5 44a7ff ffffff') },
  termiusLight: { label: 'Termius Light', colors: palette('#d5dde0', '#32364a', '#838995', '141729 f24e50 198c51 ab6918 004878 8f3c91 2091f6 eeeeee 3e4257 ff7375 21b568 fdc47d 1d6da2 ff7dc5 44a7ff ffffff') },
  dracula: { label: 'Dracula', colors: palette('#282a36', '#f8f8f2', '#44475a', '21222c ff5555 50fa7b f1fa8c bd93f9 ff79c6 8be9fd f8f8f2 6272a4 ff6e6e 69ff94 ffffa5 d6acff ff92df a4ffff ffffff') },
  nord: { label: 'Nord', colors: palette('#2e3440', '#d8dee9', '#434c5e', '3b4252 bf616a a3be8c ebcb8b 81a1c1 b48ead 88c0d0 e5e9f0 4c566a bf616a a3be8c ebcb8b 81a1c1 b48ead 8fbcbb eceff4') },
  solarizedDark: { label: 'Solarized Dark', colors: palette('#002b36', '#93a1a1', '#073642', '073642 dc322f 859900 b58900 268bd2 d33682 2aa198 eee8d5 586e75 cb4b16 657b83 839496 93a1a1 6c71c4 93a1a1 fdf6e3') },
  solarizedLight: { label: 'Solarized Light', colors: palette('#fdf6e3', '#586e75', '#eee8d5', '073642 dc322f 859900 b58900 268bd2 d33682 2aa198 eee8d5 586e75 cb4b16 657b83 839496 93a1a1 6c71c4 93a1a1 fdf6e3') },
  oneDark: { label: 'One Dark', colors: palette('#282c34', '#abb2bf', '#3e4451', '282c34 e06c75 98c379 e5c07b 61afef c678dd 56b6c2 abb2bf 5c6370 e06c75 98c379 e5c07b 61afef c678dd 56b6c2 ffffff') },
  tokyoNight: { label: 'Tokyo Night', colors: palette('#1a1b26', '#c0caf5', '#33467c', '15161e f7768e 9ece6a e0af68 7aa2f7 bb9af7 7dcfff a9b1d6 414868 ff899d b9f27c ff9e64 8db0ff c7a9ff a4daff c0caf5') },
  gruvbox: { label: 'Gruvbox Dark', colors: palette('#282828', '#ebdbb2', '#504945', '282828 cc241d 98971a d79921 458588 b16286 689d6a a89984 928374 fb4934 b8bb26 fabd2f 83a598 d3869b 8ec07c ebdbb2') },
  monokai: { label: 'Monokai', colors: palette('#272822', '#f8f8f2', '#49483e', '272822 f92672 a6e22e e6db74 66d9ef ae81ff 38ccd1 f8f8f2 75715e ff4c98 c3eb72 f3e890 80e5fb c7a7ff 68e8ee ffffff') },
  mocha: { label: 'Catppuccin Mocha', colors: palette('#1e1e2e', '#cdd6f4', '#45475a', '45475a f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 bac2de 585b70 f38ba8 a6e3a1 f9e2af 89b4fa f5c2e7 94e2d5 a6adc8') },
  latte: { label: 'Catppuccin Latte', colors: palette('#eff1f5', '#4c4f69', '#ccd0da', '5c5f77 d20f39 40a02b df8e1d 1e66f5 ea76cb 179299 acb0be 6c6f85 d20f39 40a02b df8e1d 1e66f5 ea76cb 179299 bcc0cc') },
  ubuntu: { label: 'Ubuntu', colors: palette('#300a24', '#eeeeec', '#5e2750', '2e3436 cc0000 4e9a06 c4a000 3465a4 75507b 06989a d3d7cf 555753 ef2929 8ae234 fce94f 729fcf ad7fa8 34e2e2 eeeeec') },
  campbell: { label: 'Windows Campbell', colors: palette('#0c0c0c', '#cccccc', '#364f68', '0c0c0c c50f1f 13a10e c19c00 0037da 881798 3a96dd cccccc 767676 e74856 16c60c f9f1a5 3b78ff b4009e 61d6d6 f2f2f2') },
}

export function importedColors(theme: ImportedTheme): ITheme {
  return { ...palette(theme.background, theme.foreground, theme.selection, theme.ansi.map(color => color.slice(1)).join(' ')), cursor: theme.cursor }
}
