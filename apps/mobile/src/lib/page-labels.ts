const names: Record<string, string> = {
  home: 'Library', movie: 'Movies', show: 'Shows', search: 'Search', offline: 'Downloads', settings: 'Settings', server: 'Server', password: 'Password',
  subtitles: 'Subtitles you added', people: 'People and host', folders: 'Folders', downloads: 'Download to the server', 'movie-requests': 'Movie requests', history: 'Watch history',
};
/** What a Back pill calls the page it returns to: a folder opened from Folders is named after the folder. */
export const pageLabel = ({ tab, folder }: { tab: string; folder: string | null }) => folder ? folder.split(/[\\/]/).filter(Boolean).pop() || folder : names[tab] ?? 'Library';
