const modifiers = ['Command', 'Control', 'Alt', 'Shift', 'Super'] as const;
const modifierAliases = new Map<string, typeof modifiers[number]>([
  ['cmd', 'Command'], ['command', 'Command'], ['ctrl', 'Control'], ['control', 'Control'],
  ['alt', 'Alt'], ['option', 'Alt'], ['shift', 'Shift'], ['super', 'Super'], ['meta', 'Super'],
]);
const namedKeys = 'Space Tab Backspace Delete Insert Enter Up Down Left Right Home End PageUp PageDown Escape VolumeUp VolumeDown VolumeMute MediaNextTrack MediaPreviousTrack MediaStop MediaPlayPause Plus'.split(' ');
const punctuation = new Map([
  ['Equal', '='], ['Minus', '-'], ['Comma', ','], ['Period', '.'], ['Slash', '/'],
  ['Semicolon', ';'], ['Quote', "'"], ['Backquote', '`'], ['BracketLeft', '['],
  ['BracketRight', ']'], ['Backslash', '\\'], ['NumpadAdd', 'numadd'], ['NumpadSubtract', 'numsub'],
  ['NumpadMultiply', 'nummult'], ['NumpadDivide', 'numdiv'], ['NumpadDecimal', 'numdec'],
]);
const named = new Map(namedKeys.map((key) => [key.toLowerCase(), key]));
for (const direction of ['Up', 'Down', 'Left', 'Right']) named.set(`arrow${direction.toLowerCase()}`, direction);
named.set('esc', 'Escape');
named.set('return', 'Enter');

export function normalizeAccelerator(input: string, mac: boolean): string | null {
  if (input === '') return '';
  const tokens = input.split('+').map((token) => token.trim().toLowerCase());
  const last = tokens.pop() ?? '';
  const key = named.get(last) ?? (/^(?:[a-z0-9]|f(?:[1-9]|1\d|2[0-4]))$/.test(last) ? last.toUpperCase()
    : /^(?:num[0-9]|numadd|numsub|nummult|numdiv|numdec)$/.test(last) || [...punctuation.values()].includes(last) ? last : null);
  if (!key) return null;
  const selected = new Set<string>();
  for (const token of tokens) {
    const modifier = ['commandorcontrol', 'cmdorctrl'].includes(token)
      ? (mac ? 'Command' : 'Control') : modifierAliases.get(token);
    if (!modifier || selected.has(modifier)) return null;
    selected.add(!mac && modifier === 'Command' ? 'Super' : modifier);
  }
  if (!selected.size && !/^(?:F\d+|Media|Volume)/.test(key)) return null;
  return [...modifiers.filter((modifier) => selected.has(modifier)), key].join('+');
}

export function acceleratorFromEvent(event: KeyboardEvent, mac: boolean): string | null {
  if (event.isComposing || event.getModifierState?.('AltGraph')) return null;
  const { code, key } = event;
  const physical = /^Key([A-Z])$|^Digit([0-9])$|^Numpad([0-9])$/.exec(code);
  const primary = physical ? physical[1] ?? physical[2] ?? `num${physical[3]}`
    : punctuation.get(code) ?? (key === ' ' ? 'Space' : key === '+' ? 'Plus' : key);
  return normalizeAccelerator([
    ...(event.metaKey ? [mac ? 'Command' : 'Super'] : []),
    ...(event.ctrlKey ? ['Control'] : []), ...(event.altKey ? ['Alt'] : []),
    ...(event.shiftKey ? ['Shift'] : []), primary,
  ].join('+'), mac);
}

export const RESERVED_SHORTCUTS = new Set(['Command+K', 'Super+K', 'Control+K', 'Control+Alt+U', 'Alt+O']);
