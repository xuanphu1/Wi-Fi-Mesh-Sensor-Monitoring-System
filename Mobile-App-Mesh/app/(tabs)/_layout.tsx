import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LayoutGrid, Wifi, GitBranch, Activity } from 'lucide-react-native';
import { COLORS } from '../../src/constants/theme';
import { useTr } from '../../src/store/useLanguageStore';

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const { tr } = useTr();
  const bottomPad = Math.max(8, insets.bottom);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: COLORS.background },
        tabBarStyle: {
          backgroundColor: COLORS.shell,
          borderTopColor: COLORS.borderSubtle,
          borderTopWidth: 1,
          height: 54 + bottomPad,
          paddingBottom: bottomPad,
          paddingTop: 6,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '600',
        },
        tabBarActiveTintColor: COLORS.primary,
        tabBarInactiveTintColor: COLORS.textMuted,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: tr('Dashboard', 'Tổng quan'),
          tabBarIcon: ({ color }) => <LayoutGrid size={19} color={color} />,
        }}
      />
      <Tabs.Screen
        name="gateway"
        options={{
          title: tr('Gateways', 'Gateway'),
          tabBarIcon: ({ color }) => <Wifi size={19} color={color} />,
        }}
      />
      <Tabs.Screen
        name="nodes"
        options={{
          title: tr('Nodes', 'Node'),
          tabBarIcon: ({ color }) => <GitBranch size={19} color={color} />,
        }}
      />
      <Tabs.Screen
        name="sensors"
        options={{
          title: tr('Sensors', 'Cảm biến'),
          tabBarIcon: ({ color }) => <Activity size={19} color={color} />,
        }}
      />

      <Tabs.Screen name="map" options={{ href: null }} />
      <Tabs.Screen name="history" options={{ href: null }} />
      <Tabs.Screen name="alerts" options={{ href: null }} />
      <Tabs.Screen name="ota-gateway" options={{ href: null }} />
      <Tabs.Screen name="ota-nodes" options={{ href: null }} />
      <Tabs.Screen name="system-settings" options={{ href: null }} />
      <Tabs.Screen name="hardware-pinout" options={{ href: null }} />
      <Tabs.Screen name="about" options={{ href: null }} />

      <Tabs.Screen name="firmware" options={{ href: null }} />
      <Tabs.Screen name="server" options={{ href: null }} />
    </Tabs>
  );
}
