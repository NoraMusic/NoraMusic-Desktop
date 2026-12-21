export interface AppUpdateRelease {
  id: string;
  latestVersion: string;
  forceUpdate: boolean;
  minSupportedVersion?: string;
  changelog: string;
  sizeBytes: number;
}

export interface AppUpdateState {
  currentVersion: string;
  release?: AppUpdateRelease;
  phase: 'idle' | 'downloading' | 'verifying' | 'opening' | 'opened' | 'error';
  downloadedBytes: number;
  retrying?: string;
  error?: string;
}
