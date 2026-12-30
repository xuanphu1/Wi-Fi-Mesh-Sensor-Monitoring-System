import React, { useEffect, useRef } from 'react';
import { Animated, Text, StyleSheet, View, TouchableOpacity } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Info, CheckCircle, AlertTriangle, XCircle, X } from 'lucide-react-native';
import { useToastStore, ToastType } from '../store/useToastStore';
import { COLORS, SHADOWS, SIZES } from '../constants/theme';

const TOAST_DURATION = 4500;

export default function GlobalToast() {
  const { visible, title, message, type, hideToast } = useToastStore();
  const insets = useSafeAreaInsets();
  const translateY = useRef(new Animated.Value(-150)).current;
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;

    if (visible) {
      Animated.parallel([
        Animated.timing(translateY, {
          toValue: insets.top > 0 ? insets.top + 8 : 16,
          duration: 220,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 220,
          useNativeDriver: true,
        }),
      ]).start();

      timeout = setTimeout(() => {
        hideToast();
      }, TOAST_DURATION);
    } else {
      Animated.parallel([
        Animated.timing(translateY, {
          toValue: -150,
          duration: 200,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0,
          duration: 200,
          useNativeDriver: true,
        }),
      ]).start();
    }

    return () => clearTimeout(timeout);
  }, [visible, insets.top, hideToast, opacity, translateY]);

  const getToastStyle = (t: ToastType) => {
    switch (t) {
      case 'success':
        return { border: COLORS.successBorder, icon: <CheckCircle size={18} color={COLORS.success} /> };
      case 'warning':
        return { border: COLORS.warningBorder, icon: <AlertTriangle size={18} color={COLORS.warning} /> };
      case 'error':
        return { border: COLORS.errorBorder, icon: <XCircle size={18} color={COLORS.error} /> };
      case 'info':
      default:
        return { border: COLORS.primaryBorder, icon: <Info size={18} color={COLORS.primary} /> };
    }
  };

  const styleConfig = getToastStyle(type);

  return (
    <Animated.View
      style={[
        styles.container,
        SHADOWS.floating,
        {
          borderColor: styleConfig.border,
          transform: [{ translateY }],
          opacity,
        },
      ]}
      pointerEvents={visible ? 'auto' : 'none'}
    >
      <View style={styles.content}>
        <View style={styles.iconContainer}>{styleConfig.icon}</View>
        <View style={styles.textContainer}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.message}>{message}</Text>
        </View>
        <TouchableOpacity style={styles.closeButton} onPress={hideToast}>
          <X size={16} color={COLORS.textMuted} />
        </TouchableOpacity>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 16,
    right: 16,
    backgroundColor: COLORS.surfaceLight,
    borderRadius: SIZES.radius,
    borderWidth: 1,
    zIndex: 9999,
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
  },
  iconContainer: {
    marginRight: 10,
  },
  textContainer: {
    flex: 1,
    marginRight: 8,
  },
  title: {
    color: COLORS.textMain,
    fontSize: 13.5,
    fontWeight: '600',
    marginBottom: 2,
  },
  message: {
    color: COLORS.secondary,
    fontSize: 12,
    lineHeight: 17,
  },
  closeButton: {
    padding: 4,
  },
});
