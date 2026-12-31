import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Drawer } from 'expo-router/drawer';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import AppDrawerContent from '@/components/AppDrawerContent';
import GlobalToast from '@/components/GlobalToast';
import { WebSocketProvider } from '@/components/WebSocketProvider';
import { COLORS } from '@/constants/theme';
import { loadSavedEndpoint } from '@/services/api';
import { useLanguageStore } from '@/store/useLanguageStore';

function RuntimeBootstrap() {
  useEffect(() => {
    void loadSavedEndpoint();
    void useLanguageStore.getState().loadLang();
  }, []);
  return null;
}

export default function RootLayout() {
  const queryClient = useMemo(() => new QueryClient(), []);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: COLORS.background }}>
      <QueryClientProvider client={queryClient}>
        <WebSocketProvider>
          <RuntimeBootstrap />
          <StatusBar style="light" />
          <Drawer
            backBehavior="history"
            drawerContent={(props) => <AppDrawerContent navigation={props.navigation} />}
            screenOptions={{
              headerShown: false,
              drawerType: 'front',
              drawerStyle: {
                backgroundColor: COLORS.shell,
                width: 272,
              },
              overlayColor: 'rgba(5, 8, 15, 0.7)',
              sceneStyle: {
                backgroundColor: COLORS.background,
              },
            }}
          >
            <Drawer.Screen name="(tabs)" options={{ title: 'MSEMS' }} />
            <Drawer.Screen name="node-detail" options={{ drawerItemStyle: { display: 'none' } }} />
            <Drawer.Screen name="settings" options={{ drawerItemStyle: { display: 'none' } }} />
            <Drawer.Screen name="+not-found" options={{ drawerItemStyle: { display: 'none' } }} />
          </Drawer>
          <GlobalToast />
        </WebSocketProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
