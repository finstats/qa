// The addresses a page may be handed and what must become of them, for whoever tests a guard against `javascript:` links.
// FinUI's own element builder refused them; React refuses the worst itself, and an app on Preact has a guard of its own
// (FinStats: ui/src/lib/guard.ts), so FinStats' QA is the other reader of these.

/** Set as given: http(s), or relative to the page. */
export const FINE = ['/items/abc', 'https://finstats.no/', 'http://192.168.1.10:8096/web/', '#season-1', '?page=2', 'relative/path', '//cdn.example/x.png', ''];

/** A script, however it is written: a browser drops spaces and controls from a scheme before it reads it. */
export const SCRIPTS = ['javascript:alert(1)', 'JavaScript:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', '\u0001javascript:x'];
/** Any other scheme: never set either. */
export const OTHERS = ['data:text/html,<b>x</b>', 'vbscript:x', 'blob:https://x/y'];
/** Where a browser follows an address. */
export const FOLLOWED = ['href', 'src', 'action', 'formAction', 'poster', 'xlinkHref'];

/** A picture may be a data: image, which runs no script: in `src` and `poster` alone, and no other kind of data. */
export const PICTURES = ['data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%2F%3E', 'data:image/png;base64,iVBORw0KGgo='];
export const TAKES_PICTURES = ['src', 'poster'];

/** A frame's document is never markup somebody was handed: `srcDoc` is refused whatever it holds. */
export const MARKUP = '<p>hi</p>';
