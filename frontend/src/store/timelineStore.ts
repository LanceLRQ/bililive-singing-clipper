import { create } from "zustand";
import type { EditSegmentInput, EditSegmentView } from "@/api/types";

export interface EditableSegment {
  clientKey: string;
  id: number | null;
  source_detection_id: number | null;
  sort_order: number;
  title: string;
  start_ms: number;
  end_ms: number;
  label: string;
  is_manually_modified: boolean;
  is_confirmed: boolean;
  is_false_positive: boolean;
  notes: string | null;
  is_exported: boolean;
  export_count: number;
}

const MAX_HISTORY = 100;
let seqCounter = 1;

function nextClientKey(): string {
  seqCounter += 1;
  return `seg-${Date.now()}-${seqCounter}`;
}

function cloneList(list: EditableSegment[]): EditableSegment[] {
  return list.map((item) => ({ ...item }));
}

function normalizeAndSort(list: EditableSegment[]): EditableSegment[] {
  return [...list]
    .sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms)
    .map((item, idx) => ({ ...item, sort_order: idx + 1 }));
}

function fromServer(items: EditSegmentView[]): EditableSegment[] {
  return normalizeAndSort(
    items.map((item) => ({
      clientKey: `srv-${item.id}`,
      id: item.id,
      source_detection_id: item.source_detection_id,
      sort_order: item.sort_order,
      title: item.title,
      start_ms: item.start_ms,
      end_ms: item.end_ms,
      label: item.label,
      is_manually_modified: item.is_manually_modified,
      is_confirmed: item.is_confirmed,
      is_false_positive: item.is_false_positive,
      notes: item.notes,
      is_exported: item.is_exported,
      export_count: item.export_count,
    }))
  );
}

interface TimelineState {
  items: EditableSegment[];
  past: EditableSegment[][];
  future: EditableSegment[][];
  selectedKeys: string[];
  activeKey: string | null;
  dirty: boolean;
  zoom: number;

  setZoom: (zoom: number) => void;
  initFromServer: (serverItems: EditSegmentView[]) => void;
  selectSegment: (key: string | null, multi?: boolean) => void;
  stepSelection: (delta: -1 | 1) => EditableSegment | null;
  pushSnapshot: (snapshot?: EditableSegment[]) => void;
  previewUpdate: (key: string, patch: Partial<EditableSegment>) => void;
  commitUpdate: (key: string, patch: Partial<EditableSegment>) => void;
  addSegment: (startMs: number, endMs: number, title?: string) => EditableSegment;
  duplicateSegment: (key: string) => EditableSegment | null;
  deleteSegment: (key: string) => void;
  clearAllSegments: () => void;
  mergeSelected: () => boolean;
  splitAt: (key: string, splitAtMs: number) => boolean;
  undo: () => void;
  redo: () => void;
  toSavePayload: () => EditSegmentInput[];
}

export const useTimelineStore = create<TimelineState>((set, get) => ({
  items: [],
  past: [],
  future: [],
  selectedKeys: [],
  activeKey: null,
  dirty: false,
  zoom: 1,

  setZoom: (zoom) => set({ zoom: Math.max(1, Math.min(60, zoom)) }),

  initFromServer: (serverItems) => {
    const converted = fromServer(serverItems);
    const prevActive = get().activeKey;
    const stillExists = prevActive && converted.some((i) => i.clientKey === prevActive);
    const nextActive = stillExists ? prevActive : (converted[0]?.clientKey ?? null);
    set({
      items: converted,
      past: [],
      future: [],
      selectedKeys: nextActive ? [nextActive] : [],
      activeKey: nextActive,
      dirty: false,
    });
  },

  selectSegment: (key, multi = false) => {
    if (!key) {
      set({ selectedKeys: [], activeKey: null });
      return;
    }
    if (!multi) {
      set({ selectedKeys: [key], activeKey: key });
      return;
    }
    const cur = get().selectedKeys;
    const exists = cur.includes(key);
    const next = exists ? cur.filter((k) => k !== key) : [...cur, key];
    set({
      selectedKeys: next,
      activeKey: exists ? (next[next.length - 1] ?? null) : key,
    });
  },

  stepSelection: (delta) => {
    const { items, activeKey } = get();
    if (items.length === 0) return null;
    const curIdx = items.findIndex((i) => i.clientKey === activeKey);
    let nextIdx = 0;
    if (curIdx >= 0) {
      nextIdx = (curIdx + delta + items.length) % items.length;
    } else if (delta < 0) {
      nextIdx = items.length - 1;
    }
    const target = items[nextIdx];
    set({ activeKey: target.clientKey, selectedKeys: [target.clientKey] });
    return target;
  },

  pushSnapshot: (snapshot) => {
    const base = cloneList(snapshot ?? get().items);
    const past = [...get().past, base].slice(-MAX_HISTORY);
    set((state) => ({
      items: normalizeAndSort(state.items),
      past,
      future: [],
    }));
  },

  previewUpdate: (key, patch) => {
    set((state) => ({
      items: state.items.map((item) =>
        item.clientKey === key
          ? { ...item, ...patch, is_manually_modified: true }
          : item
      ),
      dirty: true,
    }));
  },

  commitUpdate: (key, patch) => {
    const prev = cloneList(get().items);
    const next = normalizeAndSort(
      prev.map((item) =>
        item.clientKey === key
          ? { ...item, ...patch, is_manually_modified: true }
          : item
      )
    );
    set((state) => ({
      items: next,
      past: [...state.past, prev].slice(-MAX_HISTORY),
      future: [],
      dirty: true,
    }));
  },

  addSegment: (startMs, endMs, title) => {
    const prev = cloneList(get().items);
    const safeStart = Math.max(0, Math.round(startMs));
    const safeEnd = Math.max(safeStart + 1000, Math.round(endMs));
    const safeTitle = title?.trim() || `片段 ${prev.length + 1}`;
    const created: EditableSegment = {
      clientKey: nextClientKey(),
      id: null,
      source_detection_id: null,
      sort_order: prev.length + 1,
      title: safeTitle,
      start_ms: safeStart,
      end_ms: safeEnd,
      label: "singing",
      is_manually_modified: true,
      is_confirmed: false,
      is_false_positive: false,
      notes: null,
      is_exported: false,
      export_count: 0,
    };
    const next = normalizeAndSort([...prev, created]);
    set((state) => ({
      items: next,
      past: [...state.past, prev].slice(-MAX_HISTORY),
      future: [],
      activeKey: created.clientKey,
      selectedKeys: [created.clientKey],
      dirty: true,
    }));
    return created;
  },

  duplicateSegment: (key) => {
    const { items } = get();
    const target = items.find((i) => i.clientKey === key);
    if (!target) return null;
    const prev = cloneList(items);
    const created: EditableSegment = {
      ...target,
      clientKey: nextClientKey(),
      id: null,
      title: `片段 ${prev.length + 1}`,
      is_manually_modified: true,
      is_confirmed: false,
      is_false_positive: false,
      is_exported: false,
      export_count: 0,
    };
    const next = normalizeAndSort([...prev, created]);
    set((state) => ({
      items: next,
      past: [...state.past, prev].slice(-MAX_HISTORY),
      future: [],
      activeKey: created.clientKey,
      selectedKeys: [created.clientKey],
      dirty: true,
    }));
    return created;
  },

  deleteSegment: (key) => {
    const prev = cloneList(get().items);
    const next = normalizeAndSort(prev.filter((item) => item.clientKey !== key));
    const nextActive = next[0]?.clientKey ?? null;
    set((state) => ({
      items: next,
      past: [...state.past, prev].slice(-MAX_HISTORY),
      future: [],
      activeKey: state.activeKey === key ? nextActive : state.activeKey,
      selectedKeys: state.selectedKeys.filter((k) => k !== key),
      dirty: true,
    }));
  },

  clearAllSegments: () => {
    const { items } = get();
    if (items.length === 0) return;
    const prev = cloneList(items);
    set((state) => ({
      items: [],
      past: [...state.past, prev].slice(-MAX_HISTORY),
      future: [],
      activeKey: null,
      selectedKeys: [],
      dirty: true,
    }));
  },

  mergeSelected: () => {
    const { items, selectedKeys } = get();
    const targets = items.filter((i) => selectedKeys.includes(i.clientKey));
    if (targets.length < 2) return false;
    const prev = cloneList(items);
    const sortedTargets = [...targets].sort((a, b) => a.start_ms - b.start_ms);
    const first = sortedTargets[0];
    const merged: EditableSegment = {
      ...first,
      start_ms: Math.min(...sortedTargets.map((t) => t.start_ms)),
      end_ms: Math.max(...sortedTargets.map((t) => t.end_ms)),
      is_manually_modified: true,
      is_false_positive: false,
    };
    const dropKeys = new Set(sortedTargets.slice(1).map((t) => t.clientKey));
    const next = normalizeAndSort(
      items
        .filter((i) => !dropKeys.has(i.clientKey))
        .map((i) => (i.clientKey === first.clientKey ? merged : i))
    );
    set((state) => ({
      items: next,
      past: [...state.past, prev].slice(-MAX_HISTORY),
      future: [],
      activeKey: merged.clientKey,
      selectedKeys: [merged.clientKey],
      dirty: true,
    }));
    return true;
  },

  splitAt: (key, splitAtMs) => {
    const { items } = get();
    const target = items.find((i) => i.clientKey === key);
    if (!target) return false;
    const split = Math.round(splitAtMs);
    if (split - target.start_ms < 500 || target.end_ms - split < 500) {
      return false;
    }
    const prev = cloneList(items);
    const left: EditableSegment = {
      ...target,
      end_ms: split,
      title: `${target.title} (1)`,
      is_manually_modified: true,
      is_confirmed: false,
    };
    const right: EditableSegment = {
      ...target,
      clientKey: nextClientKey(),
      id: null,
      start_ms: split,
      title: `${target.title} (2)`,
      is_manually_modified: true,
      is_confirmed: false,
      is_exported: false,
      export_count: 0,
    };
    const next = normalizeAndSort(
      items.flatMap((i) => (i.clientKey === key ? [left, right] : [i]))
    );
    set((state) => ({
      items: next,
      past: [...state.past, prev].slice(-MAX_HISTORY),
      future: [],
      activeKey: right.clientKey,
      selectedKeys: [right.clientKey],
      dirty: true,
    }));
    return true;
  },

  undo: () => {
    const { past, items, future } = get();
    if (past.length === 0) return;
    const previous = past[past.length - 1];
    set({
      items: cloneList(previous),
      past: past.slice(0, -1),
      future: [cloneList(items), ...future].slice(0, MAX_HISTORY),
      dirty: true,
    });
  },

  redo: () => {
    const { past, items, future } = get();
    if (future.length === 0) return;
    const next = future[0];
    set({
      items: cloneList(next),
      past: [...past, cloneList(items)].slice(-MAX_HISTORY),
      future: future.slice(1),
      dirty: true,
    });
  },

  toSavePayload: () =>
    get().items.map((item) => ({
      id: item.id,
      source_detection_id: item.source_detection_id,
      title: item.title,
      start_ms: item.start_ms,
      end_ms: item.end_ms,
      label: item.label,
      is_manually_modified: item.is_manually_modified,
      is_confirmed: item.is_confirmed,
      is_false_positive: false,
      notes: item.notes,
    })),
}));
