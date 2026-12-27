#include "mesh_stream_parser.h"
#include "mesh_highrate.h"

#include <string.h>

void mesh_stream_parser_init(mesh_stream_parser_t *parser) {
  if (parser != NULL) {
    memset(parser, 0, sizeof(*parser));
  }
}

bool mesh_stream_parser_push(mesh_stream_parser_t *parser,
                             const uint8_t *bytes, size_t length,
                             mesh_stream_frame_cb_t on_frame, void *context) {
  if (parser == NULL || (bytes == NULL && length != 0) || on_frame == NULL) {
    return false;
  }

  bool valid = true;
  for (size_t i = 0; i < length; i++) {
    uint8_t byte = bytes[i];

    /* Active MSBIN v1 binary frame accumulation: 0xAA 0x55 <len_le> <payload> <crc16> */
    if (parser->in_binary_frame) {
      if (parser->length == 1U) {
        if (byte != MESH_BIN_SYNC1) {
          /* False sync — reset and re-evaluate current byte */
          parser->in_binary_frame = false;
          parser->length = 0;
          parser->binary_expected_len = 0;
          if (byte == MESH_BIN_SYNC0) {
            parser->in_binary_frame = true;
            parser->buffer[parser->length++] = byte;
          }
          continue;
        }
        parser->buffer[parser->length++] = byte;
        continue;
      }

      if (parser->length < sizeof(parser->buffer)) {
        parser->buffer[parser->length++] = byte;
      } else {
        parser->in_binary_frame = false;
        parser->length = 0;
        parser->binary_expected_len = 0;
        valid = false;
        continue;
      }

      if (parser->length == 4U) {
        uint16_t payload_len =
            (uint16_t)parser->buffer[2] | ((uint16_t)parser->buffer[3] << 8);
        size_t total_len = (size_t)payload_len + 6U;
        if (payload_len < MESH_BIN_MIN_PAYLOAD_LEN ||
            total_len > sizeof(parser->buffer)) {
          parser->in_binary_frame = false;
          parser->length = 0;
          parser->binary_expected_len = 0;
          valid = false;
          continue;
        }
        parser->binary_expected_len = total_len;
      }

      if (parser->binary_expected_len > 0 &&
          parser->length >= parser->binary_expected_len) {
        size_t frame_len = parser->length;
        parser->in_binary_frame = false;
        parser->length = 0;
        parser->binary_expected_len = 0;
        if (!on_frame(parser->buffer, frame_len, context)) {
          valid = false;
        }
      }
      continue;
    }

    if (parser->discarding_oversized_frame) {
      if (byte == '\n') {
        parser->discarding_oversized_frame = false;
        parser->length = 0;
      }
      continue;
    }

    /* Detect start of an MSBIN v1 binary frame when idle at boundary */
    if (parser->length == 0 && byte == MESH_BIN_SYNC0) {
      parser->in_binary_frame = true;
      parser->binary_expected_len = 0;
      parser->buffer[parser->length++] = byte;
      continue;
    }

    if (byte == '\n') {
      size_t frame_length = parser->length;
      if (frame_length > 0 && parser->buffer[frame_length - 1] == '\r') {
        frame_length--;
      }
      if (frame_length > 0 &&
          !on_frame(parser->buffer, frame_length, context)) {
        valid = false;
      }
      parser->length = 0;
      continue;
    }

    if (parser->length >= sizeof(parser->buffer)) {
      parser->length = 0;
      parser->discarding_oversized_frame = true;
      valid = false;
      continue;
    }

    parser->buffer[parser->length++] = byte;
  }

  return valid;
}
