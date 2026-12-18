// What somebody must hold themselves to give a key each permission. `all` = it is about everybody, so a key for one's own
// data cannot have it. ADMIN = a Jellyfin administrator's alone.
export const ADMINS = 'a Jellyfin administrator';
export const NEEDS = {
  'now_playing:read': [], 'activity:read': [], 'statistics:read': [], 'recap:read': [], 'library:read': [], 'upcoming:read': [], 'calendar:read': [],
  'requests:read': [], 'keys:read': [], 'watchlist:read': [], 'watchlist:edit': [], 'profile:read': [], 'profile:edit': [],
  'downloads:read': ['see_downloads'], 'notifications:read': ['notify'], 'notifications:edit': ['notify'], 'addresses:read': ['see_network'],
  'server:read': ['see_server'], 'health:read': ['see_server'], 'health:edit': ['see_server', 'manage'],
  'activity:edit': ['manage'], 'tasks:read': ['manage'], 'tasks:edit': ['manage'], 'settings:read': ['manage'], 'settings:edit': ['manage'],
  'library:edit': ['manage', 'see_everyone'], 'imports:read': ['manage', 'see_everyone'], 'imports:edit': ['manage', 'see_everyone'],
  'security:read': ['see_network', 'see_everyone'], 'security:edit': ['see_network', 'see_everyone', 'manage'],
  'connections:read': ADMINS, 'backups:read': ADMINS, 'backups:edit': ADMINS, 'audit:read': ADMINS, 'access:read': ADMINS,
};
export const ABOUT_ALL = ['library:edit', 'imports:read', 'imports:edit', 'security:read', 'security:edit', 'backups:read', 'backups:edit', 'audit:read', 'access:read'];
/** What somebody holding `set` may give a key, for everybody's data where they see everybody. */
export const mayGive = (set) => Object.keys(NEEDS).filter((p) => NEEDS[p] !== ADMINS && NEEDS[p].every((n) => set.includes(n)));
