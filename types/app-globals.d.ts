// Globals that web/index.html's main inline script shares with the add-on scripts (web/*.js).
declare const $: (sel: string, el?: ParentNode) => any;
declare const esc: (s: unknown) => string;
declare let S: any;
declare const save: () => void;
declare const toast: (msg: string) => void;
declare const newId: () => string;
declare const dstr: (d: Date | string | number) => string;
declare const filt: (m: HTMLElement, langs?: boolean) => void;
declare const head: (m: HTMLElement, title: string, sub: string) => void;
declare const statsHTML: () => string;
declare const render: () => void;
declare const ROUTES: Record<string, string>;
declare const NAV: Array<[string, string, string]>;
declare const IC: Record<string, string>;
declare const ic: (name: string) => string;
declare const CFG: { telegramBot?: string; [k: string]: any };
declare const Sync: { st: string; [k: string]: any };
declare const sb: any;
declare const U: any;
declare let view: string;
declare const match: (o: any) => boolean;
declare const tipAll: () => void;
declare const navOn: () => void;
declare const loadPlan: () => Promise<void>;
interface Window { __rsLoaded?: boolean; SBResearch?: any; render: () => void; loadPlan: () => Promise<void>; }
