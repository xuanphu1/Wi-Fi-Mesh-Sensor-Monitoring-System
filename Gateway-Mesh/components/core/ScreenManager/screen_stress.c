#include "screen_stress.h"
#include "screen_renderer.h"
#include "stress_monitor.h"

#include <stdio.h>
#include <string.h>

/* Touch button coordinates on 240x320 portrait TFT */
#define BTN_DASH_X 178
#define BTN_DASH_Y 3
#define BTN_DASH_W 58
#define BTN_DASH_H 23

#define BTN_ROW_Y 274
#define BTN_ROW_H 41
#define BTN_PREV_X 4
#define BTN_PREV_W 74
#define BTN_NEXT_X 83
#define BTN_NEXT_W 74
#define BTN_RESET_X 162
#define BTN_RESET_W 74

/* Oscilloscope box coordinates (inner plot: 220 x 76 px) */
#define SCOPE_BOX_X 4
#define SCOPE_BOX_Y 100
#define SCOPE_BOX_W 232
#define SCOPE_BOX_H 86
#define SCOPE_PLOT_X 10
#define SCOPE_PLOT_Y 106
#define SCOPE_PLOT_W 220
#define SCOPE_PLOT_H 74

#define SCOPE_BG_COLOR 0x0021
#define SCOPE_GRID_COLOR 0x1104

static char c_hdr_node[20] = "";
static char c_mac_line[32] = "";
static char c_freq_line[36] = "";
static char c_ok_big[18] = "";
static char c_loss_small[16] = "";
static uint8_t c_ok_bar_pct = 255;
static char c_rx_lost[36] = "";
static char c_gl_seq[36] = "";
static char c_ovf_ws[36] = "";
static char c_multi_strip[36] = "";

static void draw_button(int16_t x, int16_t y, int16_t w, int16_t h,
                        const char *label, uint16_t bg, uint16_t border,
                        uint16_t fg) {
  tft_fill_rect(x, y, w, h, bg);
  tft_draw_rect(x, y, w, h, border);
  tft_draw_rect(x + 1, y + 1, w - 2, h - 2, border);
  int16_t len = (int16_t)strlen(label);
  int16_t tx = x + (w - len * 8) / 2;
  int16_t ty = y + (h - 8) / 2;
  tft_draw_string(tx, ty, label, fg, bg, 1);
}

static uint16_t pct_to_color(uint16_t ok_pct_x10) {
  if (ok_pct_x10 >= 1000U) {
    return TFT_GREEN;
  }
  if (ok_pct_x10 >= 990U) {
    return TFT_YELLOW;
  }
  return TFT_RED;
}

void screen_stress_reset_cache(void) {
  c_hdr_node[0] = '\0';
  c_mac_line[0] = '\0';
  c_freq_line[0] = '\0';
  c_ok_big[0] = '\0';
  c_loss_small[0] = '\0';
  c_ok_bar_pct = 255;
  c_rx_lost[0] = '\0';
  c_gl_seq[0] = '\0';
  c_ovf_ws[0] = '\0';
  c_multi_strip[0] = '\0';
}

void screen_stress_render_static(void) {
  screen_stress_reset_cache();
  tft_fill_screen(TFT_BG_MAIN);

  /* 1. Top Header (Y: 0..29) */
  tft_fill_rect(0, 0, TFT_WIDTH, 29, TFT_CARD_BG);
  tft_draw_fast_h_line(0, 29, TFT_WIDTH, TFT_CYAN);
  tft_draw_string(6, 5, "STRESS MONITOR", TFT_CYAN, TFT_CARD_BG, 1);
  draw_button(BTN_DASH_X, BTN_DASH_Y, BTN_DASH_W, BTN_DASH_H, "DASH",
              0x0151, TFT_CYAN, TFT_WHITE);

  /* 2. Node Info + % Packet OK Card (Y: 32..96) */
  tft_draw_rect(4, 32, 232, 64, TFT_CARD_BORDER);

  /* 3. Live Triangle Wave Oscilloscope Box (Y: 100..186) */
  tft_draw_rect(SCOPE_BOX_X, SCOPE_BOX_Y, SCOPE_BOX_W, SCOPE_BOX_H,
                TFT_ACCENT_CYAN);
  tft_fill_rect(SCOPE_PLOT_X, SCOPE_PLOT_Y, SCOPE_PLOT_W, SCOPE_PLOT_H,
                SCOPE_BG_COLOR);

  /* 4. Detailed Metrics Card (Y: 190..237) */
  tft_draw_rect(4, 190, 232, 47, TFT_CARD_BORDER);

  /* 5. Multi-Node Summary Strip (Y: 241..268) */
  tft_fill_rect(4, 241, 232, 27, TFT_CARD_BG);
  tft_draw_rect(4, 241, 232, 27, TFT_CARD_BORDER);
  tft_draw_string(8, 244, "NODES:", TFT_ACCENT_GOLD, TFT_CARD_BG, 1);

  /* 6. Bottom 3 Touch Buttons (Y: 274..315) */
  draw_button(BTN_PREV_X, BTN_ROW_Y, BTN_PREV_W, BTN_ROW_H, "< PREV",
              0x0151, TFT_CYAN, TFT_WHITE);
  draw_button(BTN_NEXT_X, BTN_ROW_Y, BTN_NEXT_W, BTN_ROW_H, "NEXT >",
              0x0151, TFT_CYAN, TFT_WHITE);
  draw_button(BTN_RESET_X, BTN_ROW_Y, BTN_RESET_W, BTN_ROW_H, "RESET",
              0x4000, TFT_ORANGE, TFT_YELLOW);
}

void screen_stress_render_update(size_t selected_idx, size_t active_count,
                                 bool ws_connected, bool draw_wave) {
  if (active_count == 0) {
    return;
  }
  if (selected_idx >= active_count) {
    selected_idx = 0;
  }

  stress_node_snapshot_t snap;
  uint32_t uart_ovf = 0;
  if (!stress_monitor_get_node_snapshot(selected_idx, &snap, &uart_ovf)) {
    return;
  }

  char buf[48];
  uint16_t ok_col = pct_to_color(snap.ok_pct_x10);

  /* Header node counter + waveform badge (TRI / SIN) */
  const char *wtag = (snap.wave_type == 2U) ? "SIN" : "TRI";
  snprintf(buf, sizeof(buf), "NODE %u/%u L%u [%s]",
           (unsigned)(selected_idx + 1U), (unsigned)active_count,
           (unsigned)snap.mesh_level, wtag);
  draw_text_cached_box(6, 17, 166, 8, c_hdr_node, sizeof(c_hdr_node), buf,
                       ok_col, TFT_CARD_BG, 1);

  /* Node MAC + Rate */
  snprintf(buf, sizeof(buf), "MAC:%s", snap.mac);
  draw_text_cached_box(8, 36, 224, 8, c_mac_line, sizeof(c_mac_line), buf,
                       TFT_WHITE, TFT_BG_MAIN, 1);

  snprintf(buf, sizeof(buf), "%5uHz Act:%5uHz x%-3u",
           (unsigned)snap.target_hz, (unsigned)snap.actual_hz,
           (unsigned)snap.batch_size);
  draw_text_cached_box(8, 47, 224, 8, c_freq_line, sizeof(c_freq_line), buf,
                       TFT_ACCENT_CYAN, TFT_BG_MAIN, 1);

  /* Large % Packet OK + Loss % */
  snprintf(buf, sizeof(buf), "%3u.%u%%",
           (unsigned)(snap.ok_pct_x10 / 10U),
           (unsigned)(snap.ok_pct_x10 % 10U));
  draw_text_cached_box(8, 60, 112, 16, c_ok_big, sizeof(c_ok_big), buf,
                       ok_col, TFT_BG_MAIN, 2);

  snprintf(buf, sizeof(buf), "LOSS:%2u.%u%%",
           (unsigned)(snap.loss_pct_x10 / 10U),
           (unsigned)(snap.loss_pct_x10 % 10U));
  draw_text_cached_box(126, 65, 106, 8, c_loss_small, sizeof(c_loss_small),
                       buf, (snap.lost_batches > 0) ? TFT_RED : TFT_GREEN,
                       TFT_BG_MAIN, 1);

  uint8_t bar_pct = (uint8_t)(snap.ok_pct_x10 / 10U);
  draw_progress_bar_cached(8, 81, 224, 11, &c_ok_bar_pct, bar_pct, ok_col,
                           TFT_BAR_BG, TFT_CARD_BORDER);

  /* Live Oscilloscope Waveform (10 FPS via DMA strip buffer) */
  if (draw_wave) {
    tft_draw_waveform_box(SCOPE_PLOT_X, SCOPE_PLOT_Y, SCOPE_PLOT_W,
                          SCOPE_PLOT_H, snap.wave, snap.wave_count,
                          SCOPE_BG_COLOR, SCOPE_GRID_COLOR, TFT_CYAN, TFT_RED);
    /* Overlay scale & tappable TIME/DIV badge (1.2s / 12s) inside scope */
    snprintf(buf, sizeof(buf), "0..%u", (unsigned)snap.peak);
    tft_draw_string(SCOPE_PLOT_X + 2, SCOPE_PLOT_Y + 2, buf, TFT_TEXT_MUTED,
                    SCOPE_BG_COLOR, 1);
    snprintf(buf, sizeof(buf), "[%s]", stress_monitor_get_timebase_label());
    tft_draw_string(SCOPE_PLOT_X + SCOPE_PLOT_W - 50, SCOPE_PLOT_Y + 2, buf,
                    TFT_YELLOW, SCOPE_BG_COLOR, 1);
  }

  /* Detailed Counters Card */
  snprintf(buf, sizeof(buf), "RX:%-6lu Lost:%-5lu",
           (unsigned long)snap.rx_batches, (unsigned long)snap.lost_batches);
  draw_text_cached_box(8, 195, 224, 8, c_rx_lost, sizeof(c_rx_lost), buf,
                       (snap.lost_batches > 0) ? TFT_YELLOW : TFT_WHITE,
                       TFT_BG_MAIN, 1);

  snprintf(buf, sizeof(buf), "Glitch:%-4lu Seq:%-6lu",
           (unsigned long)snap.glitch_count, (unsigned long)snap.last_seq);
  draw_text_cached_box(8, 208, 224, 8, c_gl_seq, sizeof(c_gl_seq), buf,
                       (snap.glitch_count > 0) ? TFT_RED : TFT_GREENYELLOW,
                       TFT_BG_MAIN, 1);

  snprintf(buf, sizeof(buf), "UART OVF:%-3lu | WS:%s",
           (unsigned long)uart_ovf, ws_connected ? "OK " : "OFF");
  draw_text_cached_box(8, 221, 224, 8, c_ovf_ws, sizeof(c_ovf_ws), buf,
                       (uart_ovf > 0 || !ws_connected) ? TFT_RED : TFT_GREEN,
                       TFT_BG_MAIN, 1);

  /* Multi-Node Summary Strip (shows up to 3 nodes cleanly on one row) */
  stress_node_summary_t sums[STRESS_MAX_NODES];
  size_t sum_n = stress_monitor_get_summary(sums, STRESS_MAX_NODES);
  char strip[48] = "";
  size_t off = 0;
  size_t start_i = 0;
  if (sum_n > 3U && selected_idx >= 2U) {
    start_i = selected_idx - 1U;
    if (start_i + 3U > sum_n) {
      start_i = sum_n - 3U;
    }
  }
  size_t end_i = (start_i + 3U < sum_n) ? (start_i + 3U) : sum_n;
  uint16_t worst_pct = 1000U;
  for (size_t i = 0; i < sum_n; i++) {
    if (sums[i].ok_pct_x10 < worst_pct) {
      worst_pct = sums[i].ok_pct_x10;
    }
  }
  for (size_t i = start_i; i < end_i && off < sizeof(strip) - 10U; i++) {
    bool is_sel = (i == selected_idx);
    int n = snprintf(strip + off, sizeof(strip) - off, "%s%u:%u%%%s ",
                     is_sel ? "[" : "", (unsigned)(i + 1U),
                     (unsigned)(sums[i].ok_pct_x10 / 10U),
                     is_sel ? "]" : "");
    if (n > 0) {
      off += (size_t)n;
    }
  }
  draw_text_cached_box(8, 256, 224, 8, c_multi_strip, sizeof(c_multi_strip),
                       strip, pct_to_color(worst_pct), TFT_CARD_BG, 1);
}

stress_touch_action_t screen_stress_hit_test(int16_t tx, int16_t ty) {
  if (ty >= 0 && ty <= 32 && tx >= (BTN_DASH_X - 6) && tx <= TFT_WIDTH) {
    return STRESS_TOUCH_DASH;
  }
  if (ty >= SCOPE_BOX_Y && ty <= (SCOPE_BOX_Y + SCOPE_BOX_H) &&
      tx >= SCOPE_BOX_X && tx <= (SCOPE_BOX_X + SCOPE_BOX_W)) {
    return STRESS_TOUCH_TIMEBASE;
  }
  if (ty >= (BTN_ROW_Y - 6) && ty <= TFT_HEIGHT) {
    if (tx >= 0 && tx < (BTN_NEXT_X - 2)) {
      return STRESS_TOUCH_PREV;
    }
    if (tx >= (BTN_NEXT_X - 2) && tx < (BTN_RESET_X - 2)) {
      return STRESS_TOUCH_NEXT;
    }
    if (tx >= (BTN_RESET_X - 2) && tx <= TFT_WIDTH) {
      return STRESS_TOUCH_RESET;
    }
  }
  return STRESS_TOUCH_NONE;
}

void screen_stress_flash_button(stress_touch_action_t action) {
  switch (action) {
  case STRESS_TOUCH_PREV:
    draw_button(BTN_PREV_X, BTN_ROW_Y, BTN_PREV_W, BTN_ROW_H, "< PREV",
                TFT_CYAN, TFT_WHITE, TFT_BLACK);
    vTaskDelay(pdMS_TO_TICKS(60));
    draw_button(BTN_PREV_X, BTN_ROW_Y, BTN_PREV_W, BTN_ROW_H, "< PREV",
                0x0151, TFT_CYAN, TFT_WHITE);
    break;
  case STRESS_TOUCH_NEXT:
    draw_button(BTN_NEXT_X, BTN_ROW_Y, BTN_NEXT_W, BTN_ROW_H, "NEXT >",
                TFT_CYAN, TFT_WHITE, TFT_BLACK);
    vTaskDelay(pdMS_TO_TICKS(60));
    draw_button(BTN_NEXT_X, BTN_ROW_Y, BTN_NEXT_W, BTN_ROW_H, "NEXT >",
                0x0151, TFT_CYAN, TFT_WHITE);
    break;
  case STRESS_TOUCH_RESET:
    draw_button(BTN_RESET_X, BTN_ROW_Y, BTN_RESET_W, BTN_ROW_H, "RESET",
                TFT_YELLOW, TFT_WHITE, TFT_BLACK);
    vTaskDelay(pdMS_TO_TICKS(60));
    draw_button(BTN_RESET_X, BTN_ROW_Y, BTN_RESET_W, BTN_ROW_H, "RESET",
                0x4000, TFT_ORANGE, TFT_YELLOW);
    break;
  default:
    break;
  }
}
