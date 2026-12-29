#include "../vocal/dsp/vocal.h"
#include "abi.h"
#include "memory.h"

namespace {
using namespace mxcl;
constexpr const char* tags[] = {"audio-effect", "pitch-shifter", "stereo", nullptr};
constexpr Descriptor info{
    version,
    "io.github.0o120.mixelry.vocal-tune",
    "mixelry Vocal tune",
    "mixelry",
    "https://0o120.github.io/mixelry/",
    "",
    "",
    "1.0.0",
    "Tune one voice with adjustable vibrato, formant preservation and breath protection.",
    tags};

constexpr const char* roots[] = {"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"};
constexpr const char* modes[] = {"Chromatic",  "Major", "Minor",          "Dorian",
                                 "Pentatonic", "Blues", "Harmonic minor", "Minor pentatonic",
                                 "Mixolydian", "Custom"};
constexpr const char* ranges[] = {"Wide", "Lower", "Middle", "Higher"};
constexpr const char* check[] = {"Off", "On"};
constexpr double low[] = {65, 45, 85, 125}, high[] = {1050, 480, 850, 1450};
constexpr u32 masks[] = {4095, 2741, 1453, 1709, 661, 1257, 2477, 1193, 1717};
constexpr u32 alternate = sizeof(masks) / sizeof(*masks);
constexpr u32 stepped = 1, bypass = 16, automatic = 1 << 5, needsProcess = 1 << 15, labels = 1 << 16;
enum Index { Amount, Speed, Vibrato, Formant, Protect, Wet, Root, Scale, Range, Bypass, Custom };
struct Definition {
  u32 id;
  const char *name, *group, *unit;
  double def;
  u32 max;
  const char* const* options;
};
constexpr Definition parameters[] = {
    {1, "Correction", "Tuning", "%", 85, 100, nullptr},
    {2, "Retune time", "Tuning", " ms", 45, 200, nullptr},
    {3, "Vibrato retained", "Tuning", "%", 85, 100, nullptr},
    {4, "Preserve formants", "Tuning", "%", 100, 100, nullptr},
    {5, "Breath protection", "Tuning", "%", 90, 100, nullptr},
    {6, "Wet mix", "Output", "%", 100, 100, nullptr},
    {7, "Root note", "Targets", "", 0, 11, roots},
    {8, "Tuning scale", "Targets", "", 0, alternate, modes},
    {9, "Voice range", "Targets", "", 0, 3, ranges},
    {10, "Bypass", "Output", "", 0, 1, check},
    {21, "Allow C", "Custom scale", "", 1, 1, check},
    {22, "Allow C#", "Custom scale", "", 1, 1, check},
    {23, "Allow D", "Custom scale", "", 1, 1, check},
    {24, "Allow D#", "Custom scale", "", 1, 1, check},
    {25, "Allow E", "Custom scale", "", 1, 1, check},
    {26, "Allow F", "Custom scale", "", 1, 1, check},
    {27, "Allow F#", "Custom scale", "", 1, 1, check},
    {28, "Allow G", "Custom scale", "", 1, 1, check},
    {29, "Allow G#", "Custom scale", "", 1, 1, check},
    {30, "Allow A", "Custom scale", "", 1, 1, check},
    {31, "Allow A#", "Custom scale", "", 1, 1, check},
    {32, "Allow B", "Custom scale", "", 1, 1, check},
};
constexpr u32 total = sizeof(parameters) / sizeof(*parameters);
static_assert(total == Custom + 12);
int index(u32 id) {
  if (id >= 1 && id <= 10)
    return int(id) - 1;
  if (id >= 21 && id <= 32)
    return int(id) - 21 + Custom;
  return -1;
}
struct Stored {
  u32 signature, format;
  double value[total];
};
constexpr u32 magic = 0x5654584dU, format = 1;
struct Voice {
  Plugin api;
  const Host* host;
  const HostParams* back;
  Stored state;
  mxv::Kernel kernel;
  double rate;
  bool active, running;
  u32 mask() const {
    const auto* p = state.value;
    const u32 s = u32(p[Scale]);
    if (s == alternate) {
      u32 bits = 0;
      for (u32 i = 0; i < 12; ++i)
        if (p[Custom + i])
          bits |= 1u << i;
      return bits;
    }
    const u32 shift = u32(p[Root]);
    return ((masks[s] << shift) | (masks[s] >> (12 - shift))) & 4095u;
  }
  void set(const Event* ev) {
    if (!ev || ev->size < sizeof(Change) || ev->space || ev->type != 5)
      return;
    const auto& e = *reinterpret_cast<const Change*>(ev);
    if (e.note >= 0 || e.port >= 0 || e.channel >= 0 || e.key >= 0)
      return;
    const auto k = index(e.parameter);
    if (k < 0 || !__builtin_isfinite(e.value))
      return;
    double v = mxv::clamp(e.value, 0, parameters[k].max);
    state.value[k] = parameters[k].options ? double(u32(v)) : v;
  }
  template <class T> void render(T** in, T** out, u32 start, u32 end, u64 constant) {
    if (end <= start)
      return;
    T *a = out[0] + start, *b = out[1] + start;
    const auto* p = state.value;
    const int r = int(p[Range]);
    const u32 length = end - start;
    for (u32 i = 0; i < length; ++i) {
      const T l = in[0][constant & 1 ? 0 : i + start], right = in[1][constant & 2 ? 0 : i + start];
      a[i] = l;
      b[i] = right;
    }
    kernel.process(a, b, int(length), int(mask()), p[Amount] * .01, p[Speed], p[Vibrato] * .01,
                   p[Formant] * .01, p[Protect] * .01, low[r], high[r], p[Bypass] ? 0 : p[Wet] * .01);
  }
};
Voice& self(const Plugin* p) { return *static_cast<Voice*>(p->data); }
bool init(const Plugin* p) {
  Voice& z = self(p);
  z.back = z.host && z.host->query ? static_cast<const HostParams*>(z.host->query(z.host, "clap.params"))
                                   : nullptr;
  return true;
}
void destroy(const Plugin* p) {
  Voice* z = &self(p);
  z->~Voice();
  free(z);
}
bool activate(const Plugin* p, double rate, u32 min, u32 max) {
  Voice& v = self(p);
  if (v.active || !min || min > max || !__builtin_isfinite(rate) || rate < 32000 || rate > 96000 ||
      rate != int(rate))
    return false;
  v.kernel.reset(rate);
  v.rate = rate;
  v.active = true;
  return true;
}
void deactivate(const Plugin* p) {
  auto& v = self(p);
  v.active = v.running = false;
}
bool start(const Plugin* p) {
  auto& v = self(p);
  v.running = v.active;
  return v.running;
}
void stop(const Plugin* p) { self(p).running = false; }
void reset(const Plugin* p) {
  auto& v = self(p);
  if (v.active)
    v.kernel.reset(v.rate);
}
u32 latency(const Plugin* p) { return self(p).active ? u32(mxv::Kernel::latency(self(p).rate)) : 0; }
void flush(const Plugin* p, const Inputs* events, const Outputs*) {
  if (!events)
    return;
  const auto n = events->size(events);
  for (u32 i = 0; i < n; ++i)
    self(p).set(events->get(events, i));
}
i32 process(const Plugin* p, const Process* block) {
  auto& v = self(p);
  if (!v.running || !block || !block->in || !block->out || block->countIn != 1 || block->countOut != 1)
    return 0;
  const auto& in = *block->in;
  auto& out = *block->out;
  if (in.channels != 2 || out.channels != 2)
    return 0;
  const bool useFloat = in.f && out.f && in.f[0] && in.f[1] && out.f[0] && out.f[1];
  if (!useFloat && (!in.d || !out.d || !in.d[0] || !in.d[1] || !out.d[0] || !out.d[1]))
    return 0;
  const Inputs* e = block->events;
  const u32 n = e ? e->size(e) : 0;
  const u64 constant = in.same;
  out.same = 0;
  u32 cursor = 0;
  for (u32 i = 0; i <= n; ++i) {
    const auto* event = i < n ? e->get(e, i) : nullptr;
    if (i < n &&
        (!event || event->type != 5 || event->space || event->time < cursor || event->time >= block->count))
      continue;
    const u32 end = event ? event->time : block->count;
    if (useFloat)
      v.render(in.f, out.f, cursor, end, constant);
    else
      v.render(in.d, out.d, cursor, end, constant);
    if (event)
      v.set(event);
    cursor = end;
  }
  return 1;
}
u32 countParams(const Plugin*) { return total; }
bool paramInfo(const Plugin*, u32 i, Param* param) {
  if (i >= total || !param)
    return false;
  const auto& d = parameters[i];
  __builtin_memset(param, 0, sizeof(*param));
  param->id = d.id;
  param->flags = automatic | needsProcess | (d.options ? stepped | labels : 0) | (i == Bypass ? bypass : 0);
  copy(param->name, d.name);
  copy(param->group, d.group);
  param->max = d.max;
  param->initial = d.def;
  return true;
}
bool value(const Plugin* p, u32 id, double* out) {
  const auto i = index(id);
  if (i < 0 || !out)
    return false;
  *out = self(p).state.value[i];
  return true;
}
bool display(const Plugin*, u32 id, double number, char* out, u32 size) {
  const int i = index(id);
  if (i < 0 || !out || !size || !__builtin_isfinite(number))
    return false;
  const auto& d = parameters[i];
  number = mxv::clamp(number, 0, d.max);
  if (d.options)
    return copy(out, size, d.options[u32(number)]);
  char text[16];
  u32 position = 0, n = u32(number * 100 + .5);
  if (n >= 10000)
    text[position++] = char('0' + n / 10000);
  if (n >= 1000)
    text[position++] = char('0' + (n / 1000) % 10);
  text[position++] = char('0' + (n / 100) % 10);
  if (n % 100) {
    text[position++] = '.';
    text[position++] = char('0' + (n / 10) % 10);
    if (n % 10)
      text[position++] = char('0' + (n % 10));
  }
  copy(text + position, sizeof(text) - position, d.unit);
  return copy(out, size, text);
}
bool parse(const Plugin*, u32 id, const char* s, double* out) {
  const auto i = index(id);
  if (i < 0 || !s || !out)
    return false;
  const auto& d = parameters[i];
  if (d.options)
    for (u32 j = 0; j <= d.max; ++j)
      if (same(s, d.options[j])) {
        *out = j;
        return true;
      }
  while (*s == ' ')
    ++s;
  if (*s < '0' || *s > '9')
    return false;
  double n = 0;
  while (*s >= '0' && *s <= '9') {
    n = n * 10 + (*s++ - '0');
    if (n > d.max)
      return false;
  }
  if (*s == '.') {
    if (d.options)
      return false;
    double decimal = .1;
    ++s;
    while (*s >= '0' && *s <= '9') {
      n += decimal * (*s++ - '0');
      decimal *= .1;
    }
  }
  if (n > d.max || (*s && !same(s, d.unit)))
    return false;
  *out = n;
  return true;
}
u32 portCount(const Plugin*, bool) { return 1; }
bool port(const Plugin*, u32 i, bool input, Port* a) {
  if (i || !a)
    return false;
  __builtin_memset(a, 0, sizeof(*a));
  a->id = input ? 1 : 2;
  a->pair = input ? 2 : 1;
  a->flags = 1 | 2 | 8;
  a->channels = 2;
  a->layout = "stereo";
  return copy(a->name, input ? "Voice" : "Tuned voice");
}
bool save(const Plugin* p, const Writer* out) {
  if (!out || !out->write)
    return false;
  auto data = reinterpret_cast<const u8*>(&self(p).state);
  u32 left = sizeof(Stored);
  while (left) {
    const auto n = out->write(out, data, left);
    if (n <= 0 || u64(n) > left)
      return false;
    left -= u32(n);
    data += n;
  }
  return true;
}
bool load(const Plugin* p, const Reader* in) {
  if (!in || !in->read)
    return false;
  Stored next{};
  auto data = reinterpret_cast<u8*>(&next);
  u32 left = sizeof(Stored);
  while (left) {
    const auto n = in->read(in, data, left);
    if (n <= 0 || u64(n) > left)
      return false;
    left -= u32(n);
    data += n;
  }
  if (next.signature != magic || next.format != format)
    return false;
  for (u32 i = 0; i < total; ++i) {
    double n = next.value[i];
    if (!__builtin_isfinite(n) || n < 0 || n > parameters[i].max || (parameters[i].options && n != u32(n)))
      return false;
  }
  auto& v = self(p);
  v.state = next;
  if (v.back && v.back->rescan)
    v.back->rescan(v.host, 1);
  return true;
}
constexpr Parameters params{countParams, paramInfo, value, display, parse, flush};
constexpr Ports ports{portCount, port};
constexpr Latency delay{latency};
constexpr State state{save, load};
const void* query(const Plugin*, const char* key) {
  if (same(key, "clap.audio-ports"))
    return &ports;
  if (same(key, "clap.params"))
    return &params;
  if (same(key, "clap.latency"))
    return &delay;
  if (same(key, "clap.state"))
    return &state;
  return nullptr;
}
void mainThread(const Plugin*) {}
const Plugin* create(const Factory*, const Host* host, const char* id) {
  if (!same(id, info.id) || !host || host->api.major < 1)
    return nullptr;
  void* storage = malloc(sizeof(Voice));
  if (!storage)
    return nullptr;
  auto* v = new (storage) Voice{};
  v->host = host;
  v->state.signature = magic;
  v->state.format = format;
  for (u32 i = 0; i < total; ++i)
    v->state.value[i] = parameters[i].def;
  v->api = {&info, v, init, destroy, activate, deactivate, start, stop, reset, process, query, mainThread};
  return &v->api;
}
u32 count(const Factory*) { return 1; }
const Descriptor* describe(const Factory*, u32 i) { return i ? nullptr : &info; }
constexpr Factory factory{count, describe, create};
const void* find(const char* name) { return same(name, "clap.plugin-factory") ? &factory : nullptr; }
bool entryInit(const char*) { return true; }
void entryClose() {}
} // namespace
extern "C" const mxcl::Entry clap_entry{mxcl::version, entryInit, entryClose, find};
