import { useState, type ReactNode } from 'react';
import type { CloudAccount } from '../../shared/cloud';

// Keep the order and default selection in sync with the mobile user_avatar_presets.dart.
const PRESET_IDS = [
  'vinyl_rose', 'headphones_sky', 'synth_violet', 'cassette_mint', 'sunburst_amber', 'moon_indigo',
  'note_coral', 'wave_teal', 'star_berry', 'disc_emerald', 'pulse_cobalt', 'cloud_peach',
];

function defaultPreset(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 0x01000193);
  return PRESET_IDS[(hash >>> 0) % PRESET_IDS.length];
}

export function AccountAvatar({ account, avatarUrl, large = false }: {
  account: CloudAccount;
  avatarUrl: string | null;
  large?: boolean;
}) {
  const selected = account.avatar?.kind === 'preset' ? account.avatar.presetId : undefined;
  const preset = selected && PRESET_IDS.includes(selected) ? selected : defaultPreset(account.id);
  const presetUrl = `/assets/account-avatar/${preset}.png`;
  const initial = Array.from(account.nickname || account.email)[0]?.toUpperCase();
  const fallback = <AvatarImage key={presetUrl} src={presetUrl} fallback={initial} />;

  return (
    <span className={`tb-avatar-circle${large ? ' lg' : ''}`} aria-hidden="true">
      {avatarUrl ? <AvatarImage key={avatarUrl} src={avatarUrl} fallback={fallback} /> : fallback}
    </span>
  );
}

function AvatarImage({ src, fallback }: { src: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  return failed ? fallback : (
    <img className="tb-avatar-image" src={src} alt="" draggable={false} onError={() => setFailed(true)} />
  );
}
