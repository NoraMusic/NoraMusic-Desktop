import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { PlaylistSummary, PluginImportPreflight, TrackKey, TrackSummary } from '../../shared';
import type { AiMessage } from '../../shared/remoteSettings';

interface TrackMoveActions {
  up?: () => void;
  down?: () => void;
}

export interface ContextMenuExtraItem {
  label: string;
  action: () => void;
  danger?: boolean;
}

function contextMenuAnchor(event: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>) {
  event.preventDefault();
  event.stopPropagation();
  const trigger = event.currentTarget;
  if ('clientX' in event && event.button === 2) {
    return { x: event.clientX, y: event.clientY, trigger };
  }
  const rect = trigger.getBoundingClientRect();
  if (rect.width > 0 || rect.height > 0) {
    return { x: rect.left, y: rect.bottom + 6, trigger };
  }
  if ('clientX' in event && (event.detail || event.clientX || event.clientY)) {
    return { x: event.clientX, y: event.clientY, trigger };
  }
  return { x: rect.left, y: rect.bottom + 6, trigger };
}

export type ContextMenuState =
  | null
  | {
      kind: 'track';
      x: number;
      y: number;
      track: TrackSummary;
      trigger: HTMLElement;
      contextPlaylistId?: string;
      localView?: 'downloaded' | 'cached';
      move?: TrackMoveActions;
      extraItems?: ContextMenuExtraItem[];
    }
  | {
      kind: 'playlist';
      x: number;
      y: number;
      playlist: PlaylistSummary;
      trigger: HTMLElement;
    };

export interface SelectMenuItem {
  value: string;
  label: string;
  sub?: string;
  leading?: React.ReactNode;
  dividerBefore?: boolean;
}

export interface SelectMenuState {
  anchorEl: HTMLElement;
  x: number;
  y: number;
  width: number;
  items: SelectMenuItem[];
  selectedValue: string;
  onSelect: (value: string) => void;
}

export type ModalState =
  | null
  | { kind: 'createPlaylist'; initialTab?: 'create' | 'import'; initialTrack?: TrackSummary }
  | { kind: 'confirmClearQueue' }
  | { kind: 'editPlaylist'; playlist: PlaylistSummary; automaticArtwork?: PlaylistSummary['artwork'] }
  | { kind: 'batchPlaylist'; keys: TrackKey[] }
  | { kind: 'batchDownload'; keys: TrackKey[] }
  | { kind: 'trackInfo'; track: TrackSummary }
  | { kind: 'confirmLibraryAction'; title: string; description: string; label: string; confirm: () => Promise<string>; onSuccess?: () => void }
  | { kind: 'pluginDetail'; pluginId: string }
  | { kind: 'pluginPermission'; pluginId: string; mode: 'enable' | 'update'; activateSourceAfter?: string }
  | { kind: 'pluginImportPreflight'; preflight: PluginImportPreflight }
  | { kind: 'addRepo' }
  | { kind: 'importSource'; initialMode: 'url' | 'file' }
  | { kind: 'sourceDetail'; sourceId: string }
  | { kind: 'sourcePermission'; sourceId: string; activateAfter?: boolean }
  | { kind: 'relocateLocalFile'; fileId: string; trackTitle: string; oldPath?: string }
  | { kind: 'importLocalFolder' }
  | { kind: 'saveEqPreset' }
  | { kind: 'aiAssistant' }
  | { kind: 'login' }
  | { kind: 'capabilityNotice'; title: string; description: string };

interface UIContextValue {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  setSidebarCollapsed: (v: boolean) => void;

  fullPlay: boolean;
  setFullPlay: (open: boolean) => void;
  fpStyle: 'cover' | 'vinyl';
  setFpStyle: (s: 'cover' | 'vinyl') => void;
  fpPure: boolean;
  setFpPure: (v: boolean) => void;
  fpTrans: boolean;
  setFpTrans: (v: boolean) => void;

  queueOpen: boolean;
  setQueueOpen: (v: boolean) => void;
  toggleQueue: () => void;

  contextMenu: ContextMenuState;
  openTrackContextMenu: (
    e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
    track: TrackSummary,
    contextPlaylistId?: string,
    localView?: 'downloaded' | 'cached',
    move?: TrackMoveActions,
    extraItems?: ContextMenuExtraItem[],
  ) => void;
  openPlaylistContextMenu: (e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>, playlist: PlaylistSummary) => void;

  selectMenu: SelectMenuState | null;
  openSelectMenu: (
    anchorEl: HTMLElement,
    items: SelectMenuItem[],
    selectedValue: string,
    onSelect: (value: string) => void
  ) => void;

  closeFloatingMenus: (keepDrawer?: boolean) => void;

  modal: ModalState;
  openModal: (m: NonNullable<ModalState>) => void;
  closeModal: () => void;

  toastMessage: string | null;
  toastNonce: number;
  showToast: (msg: string) => void;

  recordingShortcutId: string | null;
  setRecordingShortcutId: (id: string | null) => void;

  dragOverlayVisible: boolean;
  setDragOverlayVisible: (v: boolean) => void;

  splashVisible: boolean;
  triggerSplash: () => void;
  dismissSplash: () => void;

  searchInputRef: React.RefObject<HTMLInputElement | null>;
  focusSearchInput: () => void;

  aiHistory: AiMessage[];
  setAiHistory: React.Dispatch<React.SetStateAction<AiMessage[]>>;
}

const UICtx = createContext<UIContextValue | null>(null);

export const UIProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [fullPlay, setFullPlayState] = useState(false);
  const [fpStyle, setFpStyle] = useState<'cover' | 'vinyl'>('cover');
  const [fpPure, setFpPure] = useState(false);
  const [fpTrans, setFpTrans] = useState(true);
  const [queueOpen, setQueueOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);
  const [selectMenu, setSelectMenu] = useState<SelectMenuState | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastNonce, setToastNonce] = useState(0);
  const [recordingShortcutId, setRecordingShortcutId] = useState<string | null>(null);
  const [dragOverlayVisible, setDragOverlayVisible] = useState(false);
  const [splashVisible, setSplashVisible] = useState(false);
  const [aiHistory, setAiHistory] = useState<AiMessage[]>([]);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevFocusBeforeModalRef = useRef<HTMLElement | null>(null);
  const prevFocusBeforeFullPlayRef = useRef<HTMLElement | null>(null);

  const toggleSidebar = useCallback(() => setSidebarCollapsed((v) => !v), []);

  const setFullPlay = useCallback((open: boolean) => {
    if (open) {
      prevFocusBeforeFullPlayRef.current = document.activeElement as HTMLElement | null;
      setFullPlayState(true);
    } else {
      setFullPlayState(false);
      requestAnimationFrame(() => {
        prevFocusBeforeFullPlayRef.current?.focus?.();
      });
    }
  }, []);

  const toggleQueue = useCallback(() => setQueueOpen((v) => !v), []);

  const openTrackContextMenu = useCallback(
    (e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>, track: TrackSummary, contextPlaylistId?: string, localView?: 'downloaded' | 'cached', move?: TrackMoveActions, extraItems?: ContextMenuExtraItem[]) => {
      setSelectMenu(null);
      setContextMenu({
        kind: 'track',
        ...contextMenuAnchor(e),
        track,
        contextPlaylistId,
        localView,
        move,
        extraItems,
      });
    },
    []
  );

  const openPlaylistContextMenu = useCallback((e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>, playlist: PlaylistSummary) => {
    setSelectMenu(null);
    setContextMenu({
      kind: 'playlist',
      ...contextMenuAnchor(e),
      playlist,
    });
  }, []);

  const openSelectMenu = useCallback(
    (
      anchorEl: HTMLElement,
      items: SelectMenuItem[],
      selectedValue: string,
      onSelect: (value: string) => void
    ) => {
      setContextMenu(null);
      setSelectMenu((prev) => {
        if (prev?.anchorEl === anchorEl) return null;
        const rect = anchorEl.getBoundingClientRect();
        return {
          anchorEl,
          x: rect.left,
          y: rect.bottom + 6,
          width: Math.max(156, Math.round(rect.width)),
          items,
          selectedValue,
          onSelect,
        };
      });
    },
    []
  );

  const closeFloatingMenus = useCallback((keepDrawer = false) => {
    setContextMenu(null);
    setSelectMenu(null);
    if (!keepDrawer) {
      setQueueOpen(false);
    }
  }, []);

  const openModal = useCallback((m: NonNullable<ModalState>) => {
    prevFocusBeforeModalRef.current = document.activeElement as HTMLElement | null;
    setContextMenu(null);
    setSelectMenu(null);
    setModal(m);
  }, []);

  const closeModal = useCallback(() => {
    setModal(null);
    requestAnimationFrame(() => {
      prevFocusBeforeModalRef.current?.focus?.();
    });
  }, []);

  React.useEffect(() => () => {
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
  }, []);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMessage(msg);
    setToastNonce((n) => n + 1);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 2200);
  }, []);

  const triggerSplash = useCallback(() => setSplashVisible(true), []);
  const dismissSplash = useCallback(() => setSplashVisible(false), []);

  const focusSearchInput = useCallback(() => {
    setFullPlayState(false);
    setSidebarCollapsed(false);
    setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 60);
  }, []);

  const value = useMemo<UIContextValue>(
    () => ({
      sidebarCollapsed,
      toggleSidebar,
      setSidebarCollapsed,
      fullPlay,
      setFullPlay,
      fpStyle,
      setFpStyle,
      fpPure,
      setFpPure,
      fpTrans,
      setFpTrans,
      queueOpen,
      setQueueOpen,
      toggleQueue,
      contextMenu,
      openTrackContextMenu,
      openPlaylistContextMenu,
      selectMenu,
      openSelectMenu,
      closeFloatingMenus,
      modal,
      openModal,
      closeModal,
      toastMessage,
      toastNonce,
      showToast,
      recordingShortcutId,
      setRecordingShortcutId,
      dragOverlayVisible,
      setDragOverlayVisible,
      splashVisible,
      triggerSplash,
      dismissSplash,
      searchInputRef,
      focusSearchInput,
      aiHistory,
      setAiHistory,
    }),
    [
      sidebarCollapsed,
      toggleSidebar,
      fullPlay,
      setFullPlay,
      fpStyle,
      fpPure,
      fpTrans,
      queueOpen,
      toggleQueue,
      contextMenu,
      openTrackContextMenu,
      openPlaylistContextMenu,
      selectMenu,
      openSelectMenu,
      closeFloatingMenus,
      modal,
      openModal,
      closeModal,
      toastMessage,
      toastNonce,
      showToast,
      recordingShortcutId,
      dragOverlayVisible,
      splashVisible,
      triggerSplash,
      dismissSplash,
      focusSearchInput,
      aiHistory,
    ]
  );

  return <UICtx.Provider value={value}>{children}</UICtx.Provider>;
};

export function useUI(): UIContextValue {
  const ctx = useContext(UICtx);
  if (!ctx) throw new Error('useUI must be used inside UIProvider');
  return ctx;
}
