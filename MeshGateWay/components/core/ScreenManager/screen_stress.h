#ifndef SCREEN_STRESS_H
#define SCREEN_STRESS_H

#include "screen_internal.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum {
  STRESS_TOUCH_NONE = 0,
  STRESS_TOUCH_PREV,
  STRESS_TOUCH_NEXT,
  STRESS_TOUCH_RESET,
  STRESS_TOUCH_DASH,
  STRESS_TOUCH_TIMEBASE,
} stress_touch_action_t;

/** Draw static frame & touch buttons for the Stress Test Monitor screen. */
void screen_stress_render_static(void);

/** Reset internal dirty-cache strings (call when switching into Stress screen or switching node). */
void screen_stress_reset_cache(void);

/**
 * Update live Stress Monitor metrics, multi-node strip, and 10 FPS triangle oscilloscope.
 * @param selected_idx  Index of currently selected active node [0..active_count-1].
 * @param active_count  Total active stress-testing nodes.
 * @param ws_connected  True if WebSocket to server is connected.
 * @param draw_wave     True on waveform redraw ticks (e.g. every 100 ms = 10 FPS).
 */
void screen_stress_render_update(size_t selected_idx, size_t active_count,
                                 bool ws_connected, bool draw_wave);

/** Decode an XPT2046 touch coordinate (x, y) into a Stress screen button action. */
stress_touch_action_t screen_stress_hit_test(int16_t tx, int16_t ty);

/** Briefly flash a pressed touch button for tactile feedback. */
void screen_stress_flash_button(stress_touch_action_t action);

#endif // SCREEN_STRESS_H
