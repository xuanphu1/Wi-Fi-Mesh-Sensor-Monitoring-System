import { Tabs } from 'expo-router';
import { LayoutGrid, Wifi, GitBranch, Activity } from 'lucide-react-native';
import { COLORS } from '../../src/constants/theme';

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: COLORS.background },
        tabBarStyle: {
          backgroundColor: COLORS.shell,
          borderTopColor: COLORS.borderSubtle,
          borderTopWidth: 1,
          height: 60,
          paddingBottom: 6,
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
      {/* 4 Primary Bottom Tabs */}
      <Tabs.Screen
        name="index"
        options={{
          title: 'Dashboard',
          tabBarIcon: ({ color }) => <LayoutGrid size={19} color={color} />,
        }}
      />
      <Tabs.Screen
        name="gateway"
        options={{
          title: 'Gateways',
          tabBarIcon: ({ color }) => <Wifi size={19} color={color} />,
        }}
      />
      <Tabs.Screen
        name="nodes"
        options={{
          title: 'Nodes',
          tabBarIcon: ({ color }) => <GitBranch size={19} color={color} />,
        }}
      />
      <Tabs.Screen
        name="sensors"
        options={{
          title: 'Sensors',
          tabBarIcon: ({ color }) => <Activity size={19} color={color} />,
        }}
      />

      {/* Remaining 8 Web-matched Drawer Routes (hidden from bottom bar) */}
      <Tabs.Screen name="map" options={{ href: null }} />
      <Tabs.Screen name="history" options={{ href: null }} />
      <Tabs.Screen name="alerts" options={{ href: null }} />
      <Tabs.Screen name="ota-gateway" options={{ href: null }} />
      <Tabs.Screen name="ota-nodes" options={{ href: null }} />
      <Tabs.Screen name="settings" options={{ href: null }} />
      <Tabs.Screen name="hardware-pinout" options={{ href: null }} />
      <Tabs.Screen name="about" options={{ href: null }} />

      {/* Legacy compatibility routes (hidden from bottom bar & drawer) */}
      <Tabs.Screen name="firmware" options={{ href: null }} />
      <Tabs.Screen name="server" options={{ href: null }} />
    </Tabs>
  );
}
