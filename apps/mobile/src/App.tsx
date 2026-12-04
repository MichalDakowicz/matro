import { useEffect, useRef, useState } from 'react';
import { Appearance, View, useColorScheme } from 'react-native';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { addServerToHistory, forgetServer, loadServer, saveServer } from './lib/storage';
import { connect, logout, status, type Status } from './lib/server';
import LoginScreen from './screens/LoginScreen';
import ServerScreen from './screens/ServerScreen';
import ViewerScreen from './screens/ViewerScreen';
import * as SystemUI from 'expo-system-ui';
import { colors, fontAssets, setPreferredScheme, useSceneActive } from './theme';
import { needsRemount, resolveScheme } from './palette';
import { loadThemeChoice, useThemeChoice } from './lib/theme-choice';
import { useUpdateCheck } from './lib/useUpdateCheck';
import { loadMotionChoice } from './lib/motion-choice';
import * as SecureStore from 'expo-secure-store';
import { configureTokenStorage } from './lib/server';
import { forgetOfflineAccount, offlineLibrary } from './lib/offline';
import { forgetMovieRequestAlerts } from './lib/movie-request-alerts';
import { clearPlaybackCache } from './player/diskBuffer';
import { bindPendingLinks, clearPendingLink, watchTitleLinks } from './lib/pending-link';
import { ratingStore } from './lib/useRatings';

const tokenKey = (base: string) => 'matro.session.' + Array.from(base).map(c => c.charCodeAt(0).toString(16)).join('');
configureTokenStorage({
  get: base => SecureStore.getItemAsync(tokenKey(base)),
  set: (base, token) => token ? SecureStore.setItemAsync(tokenKey(base), token) : SecureStore.deleteItemAsync(tokenKey(base)),
});

type Route =
  | { name: 'boot' }
  | { name: 'server'; initial?: string; notice?: string; returnTo?: string }
  | { name: 'login'; base: string; setup: boolean; invite?: string }
  | { name: 'viewer'; base: string };

export default function App() {
  useUpdateCheck();
  const [fontsReady] = useFonts(fontAssets);
  const [route, setRoute] = useState<Route>({ name: 'boot' });
  const routeGen = useRef(0);
  const navigate = (next: Route) => { routeGen.current++; setRoute(next); };
  const choice = useThemeChoice(), [themeReady, setThemeReady] = useState(false);
  const scheme = resolveScheme(choice, useColorScheme());
  setPreferredScheme(scheme); // before any child renders, so every colors.* read below follows it
  // Remount to re-theme, but never under a playing video: a System flip waits until the player closes.
  const playerUp = useSceneActive(), mounted = useRef({ scheme, generation: 0 });
  if (needsRemount(mounted.current.scheme, scheme, playerUp)) mounted.current = { scheme, generation: mounted.current.generation + 1 };
  useEffect(() => { void Promise.all([loadThemeChoice(), loadMotionChoice()]).finally(() => setThemeReady(true)); }, []);
  useEffect(() => watchTitleLinks(), []); // matro://title/... from Mnemo; held until the library is up
  const linkBase = route.name === 'login' || route.name === 'viewer' ? route.base : route.name === 'server' ? route.returnTo ?? null : null;
  useEffect(() => { bindPendingLinks(linkBase); }, [linkBase]); // a waiting link belongs to the server it arrived on
  // Native dialogs, the keyboard and the window background follow the choice too.
  useEffect(() => { Appearance.setColorScheme(choice === 'system' ? 'unspecified' : choice); }, [choice]);
  useEffect(() => { void SystemUI.setBackgroundColorAsync(colors.ground).catch(() => {}); }, [scheme]);

  // Reopen straight into the library when the saved server still has a live session.
  useEffect(() => {
    try { clearPlaybackCache(); } catch { /* Cache cleanup must not block startup. */ }
    (async () => {
      const base = await loadServer();
      if (!base) return navigate({ name: 'server' });
      try {
        const s = await status(base);
        if (!s.user) await forgetOfflineAccount(base).catch(() => {});
        navigate(s.user ? { name: 'viewer', base } : { name: 'login', base, setup: s.setup });
      } catch {
        if (await offlineLibrary(base).catch(() => null)) return navigate({ name: 'viewer', base });
        navigate({ name: 'server', initial: base.replace(/^https?:\/\//, ''), notice: "Couldn't reach your server." });
      }
    })();
  }, []);

  const rememberServers = async (...bases: (string | undefined)[]) => {
    for (const base of bases) if (base) await addServerToHistory(base);
  };
  const endSession = () => { clearPendingLink(); ratingStore.clear(); };
  const connected = (base: string, s: Status, invite?: string, previous?: string) => {
    if (previous && previous !== base) endSession();
    saveServer(base);
    void rememberServers(previous && previous !== base ? previous : undefined, base);
    if (previous && previous !== base) void forgetMovieRequestAlerts(previous, true).catch(() => {});
    navigate(s.user ? { name: 'viewer', base } : { name: 'login', base, setup: s.setup, invite });
  };
  const changeServer = () => { endSession(); forgetServer(); navigate({ name: 'server' }); };
  // Rejects when the other server cannot be reached, and then nothing changes. Offline saves and each server's sign-in stay where they are.
  const switchServer = async (from: string, to: string) => {
    const gen = ++routeGen.current;
    let next: { base: string; status: Status };
    try { next = await connect(to); }
    catch (error) { if (gen !== routeGen.current) return; throw error; }
    if (gen !== routeGen.current) return;
    await rememberServers(from !== next.base ? from : undefined, next.base);
    if (gen !== routeGen.current) return;
    saveServer(next.base);
    if (next.base !== from) {
      endSession();
      void forgetMovieRequestAlerts(from, true).catch(() => {});
    }
    navigate(next.status.user ? { name: 'viewer', base: next.base } : { name: 'login', base: next.base, setup: next.status.setup });
  };

  let screen = null;
  if (fontsReady && themeReady) {
    switch (route.name) {
      case 'server': {
        const returnTo = route.returnTo;
        screen = (
          <ServerScreen
            initial={route.initial}
            notice={route.notice}
            current={returnTo}
            onBack={returnTo ? () => navigate({ name: 'viewer', base: returnTo }) : undefined}
            onConnected={(base, s, invite) => connected(base, s, invite, returnTo)}
          />
        );
        break;
      }
      case 'login':
        screen = <LoginScreen base={route.base} setup={route.setup} invite={route.invite} onSignedIn={() => navigate({ name: 'viewer', base: route.base })} onChangeServer={changeServer} />;
        break;
      case 'viewer':
        screen = (
          <ViewerScreen
            key={route.base}
            base={route.base}
            onSwitchServer={to => switchServer(route.base, to)}
            onSignedOut={() => { endSession(); void forgetOfflineAccount(route.base).catch(() => {}); void forgetMovieRequestAlerts(route.base).catch(() => {}); logout(route.base).catch(() => {}); navigate({ name: 'login', base: route.base, setup: false }); }}
            onChangeServer={() => navigate({ name: 'server', returnTo: route.base })}
          />
        );
        break;
    }
  }

  return (
    <SafeAreaProvider>
      <View key={mounted.current.generation} style={{ flex: 1, backgroundColor: colors.ground }}>{screen}</View>
      <StatusBar style={scheme === 'light' ? 'dark' : 'light'} />
    </SafeAreaProvider>
  );
}
