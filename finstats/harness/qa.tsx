// What the checks need of the web UI from the inside: its modules are bundled since 2.5.0, so a check can no longer
// import one by its address. This is one more entry of the UI's own build (harness/build.mjs), kept in .cache/ and handed
// to a page of the browser stage in place of the shipped files; it is never in web/ nor in the binary.
//
//   const qa = await import('/assets/js/qa.js');
//   const shown = qa.render(qa.h(qa.StatTile, { label: 'Plays', value: '3,300' }));
//
// Being an entry beside the app's, it shares every module with the app on that page: the same tooltip, toasts, dialogs.

import { createElement, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';

export { createElement as h, Fragment } from 'react';

export { BarChart } from '@/components/ui/bar-chart';
export { Button } from '@/components/ui/button';
export { CopyButton } from '@/components/ui/copy';
export { DataTable } from '@/components/ui/data-table';
export { textValue } from '@/components/ui/data-table.plan';
export { DonutChart } from '@/components/ui/donut-chart';
export { Drawer } from '@/components/ui/drawer';
export { FormField } from '@/components/ui/field';
export { Heatmap as UiHeatmap } from '@/components/ui/heatmap';
export { Icon } from '@/components/ui/icon';
export { LineChart } from '@/components/ui/line-chart';
export { Modal } from '@/components/ui/modal';
export { PageHeader } from '@/components/ui/page-header';
export { Poster } from '@/components/ui/poster';
export { Sparkline } from '@/components/ui/sparkline';
export { StatTile } from '@/components/ui/stat-tile';
export { Tabs } from '@/components/ui/tabs';
export { toast } from '@/components/ui/toast';
export { Toggle } from '@/components/ui/toggle';
export { hideTip } from '@/components/ui/tooltip';
export { Odometer } from '@/components/motion/odometer';

export { ColumnsChart, ColumnsTable, Heatmap, HeatmapTable, RadarChart, RetentionTable } from '@/components/charts';
export { NowPlayingList, NowPlayingSection } from '@/components/now-playing';
export { api, shareRequestsOf } from '@/lib/api';
export { openDialog } from '@/lib/dialogs';
export { createBackdrop } from '@/recap/backdrop';
export { createPace } from '@/recap/pace';
export { createPack } from '@/recap/pack';
export { createSound } from '@/recap/sound';

/** Draws something in a box of its own at the end of the page (or in `into`); drawn already when this answers. */
export function render(node: ReactNode, into: Element = document.body) {
  const box = document.createElement('div');
  into.append(box);
  const root = createRoot(box);
  root.render(node);
  return {
    box,
    /** What was drawn. */
    get el() { return box.firstElementChild; },
    render: (next: ReactNode) => root.render(next),
    remove: () => { root.unmount(); box.remove(); },
  };
}

/** A component whose props a check changes from outside, as the state of a page would: `set({ error: '…' })`. */
export function held(type: Parameters<typeof createElement>[0], props: Record<string, unknown>, into?: Element) {
  let change: (more: Record<string, unknown>) => void;
  const Held = () => {
    const [now, set] = useState(props);
    change = (more) => set((was) => ({ ...was, ...more }));
    return createElement(type, now);
  };
  const shown = render(createElement(Held), into);
  return { ...shown, get el() { return shown.box.firstElementChild; }, set: (more: Record<string, unknown>) => change(more) };
}
