#pragma once

#include <cstddef>
#include <cstdint>

namespace web {

/** web/index.html with CSS/JS inlined, gzip-compressed (generated at build). */
extern const uint8_t kWebUiGz[];
extern const size_t kWebUiGzLen;
/** Quoted ETag (CRC32 of the gzip) so browsers can revalidate cheaply. */
extern const char kWebUiEtag[];

}  // namespace web
