#pragma once
// WCLAP hosts reserve space for descriptors and events inside this module.
// Each unshared Wasm instance uses a bounded arena. All allocation is done
// during setup, outside audio processing. Recycle and coalesce free blocks.
namespace mxcl {
struct alignas(16) Header {
  unsigned size;
  Header* next;
};
static Header* vacant;
static unsigned top;
extern "C" unsigned char __heap_base;
constexpr unsigned ceiling = 64U * 1024 * 1024;
constexpr unsigned page = 65536;
static unsigned address(const void* p) { return reinterpret_cast<unsigned>(p); }
} // namespace mxcl
extern "C" void* malloc(__SIZE_TYPE__ request) noexcept {
  using namespace mxcl;
  if (!request || request > ceiling - 32)
    return nullptr;
  unsigned size = (request + 15) & ~15U;
  Header** link = &vacant;
  while (*link) {
    Header* b = *link;
    if (b->size >= size) {
      if (b->size >= size + sizeof(Header) + 16) {
        auto* spare = reinterpret_cast<Header*>(address(b + 1) + size);
        spare->size = b->size - size - sizeof(Header);
        spare->next = b->next;
        *link = spare;
        b->size = size;
      } else
        *link = b->next;
      b->next = nullptr;
      return b + 1;
    }
    link = &b->next;
  }
  if (!top)
    top = (address(&__heap_base) + 15) & ~15U;
  unsigned end = top + size + sizeof(Header);
  if (end > ceiling)
    return nullptr;
  const auto count = (end + page - 1) / page;
  const auto available = __builtin_wasm_memory_size(0);
  if (count > available && __builtin_wasm_memory_grow(0, count - available) == __SIZE_MAX__)
    return nullptr;
  auto* b = reinterpret_cast<Header*>(top);
  b->size = size;
  b->next = nullptr;
  top = end;
  return b + 1;
}
extern "C" void free(void* ptr) noexcept {
  using namespace mxcl;
  if (!ptr)
    return;
  Header* b = static_cast<Header*>(ptr) - 1;
  Header** link = &vacant;
  Header* previous = nullptr;
  while (*link && address(*link) < address(b)) {
    previous = *link;
    link = &previous->next;
  }
  b->next = *link;
  *link = b;
  if (b->next && address(b + 1) + b->size == address(b->next)) {
    b->size += sizeof(Header) + b->next->size;
    b->next = b->next->next;
  }
  if (previous && address(previous + 1) + previous->size == address(b)) {
    previous->size += sizeof(Header) + b->size;
    previous->next = b->next;
  }
}
inline void* operator new(__SIZE_TYPE__, void* p) noexcept { return p; }
extern "C" void _initialize() {}
