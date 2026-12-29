#pragma once
// Minimal wasm32 ABI for mixelry plug-ins, written against the CLAP 1.2
// interface layouts. See https://github.com/free-audio/clap/tree/main/include/clap.
// No host-specific extensions or dynamic library imports.
namespace mxcl {
using u8 = unsigned char;
using i16 = short;
using u16 = unsigned short;
using i32 = int;
using u32 = unsigned;
using i64 = long long;
using u64 = unsigned long long;
struct Version {
  u32 major, minor, revision;
};
constexpr Version version{1, 2, 11};
struct Descriptor {
  Version api;
  const char *id, *name, *author, *url, *manual, *support, *release, *description;
  const char* const* features;
};
struct Host {
  Version api;
  void* data;
  const char *name, *author, *url, *release;
  const void* (*query)(const Host*, const char*);
  void (*restart)(const Host*);
  void (*wake)(const Host*);
  void (*callback)(const Host*);
};
struct Event {
  u32 size, time;
  u16 space, type;
  u32 flags;
};
struct Change {
  Event header;
  u32 parameter;
  void* cookie;
  i32 note;
  i16 port, channel, key;
  double value;
};
struct Note {
  Event header;
  i32 note;
  i16 port, channel, key;
  double velocity;
};
struct Midi {
  Event header;
  u16 port;
  u8 bytes[3];
};
struct Inputs {
  void* data;
  u32 (*size)(const Inputs*);
  const Event* (*get)(const Inputs*, u32);
};
struct Outputs {
  void* data;
  bool (*push)(const Outputs*, const Event*);
};
struct Audio {
  float** f;
  double** d;
  u32 channels, delay;
  u64 same;
};
struct Process {
  i64 time;
  u32 count;
  const Event* transport;
  const Audio* in;
  Audio* out;
  u32 countIn, countOut;
  const Inputs* events;
  const Outputs* output;
};
struct Plugin {
  const Descriptor* desc;
  void* data;
  bool (*init)(const Plugin*);
  void (*destroy)(const Plugin*);
  bool (*activate)(const Plugin*, double, u32, u32);
  void (*deactivate)(const Plugin*);
  bool (*start)(const Plugin*);
  void (*stop)(const Plugin*);
  void (*reset)(const Plugin*);
  i32 (*process)(const Plugin*, const Process*);
  const void* (*query)(const Plugin*, const char*);
  void (*onMain)(const Plugin*);
};
struct Factory {
  u32 (*count)(const Factory*);
  const Descriptor* (*describe)(const Factory*, u32);
  const Plugin* (*create)(const Factory*, const Host*, const char*);
};
struct Entry {
  Version api;
  bool (*init)(const char*);
  void (*deinit)();
  const void* (*factory)(const char*);
};
struct Port {
  u32 id;
  char name[256];
  u32 flags, channels;
  const char* layout;
  u32 pair;
};
struct Ports {
  u32 (*count)(const Plugin*, bool);
  bool (*info)(const Plugin*, u32, bool, Port*);
};
struct NotePort {
  u32 id, formats, preferred;
  char name[256];
};
struct NotePorts {
  u32 (*count)(const Plugin*, bool);
  bool (*info)(const Plugin*, u32, bool, NotePort*);
};
struct Param {
  u32 id, flags;
  void* cookie;
  char name[256], group[1024];
  double min, max, initial;
};
struct Parameters {
  u32 (*count)(const Plugin*);
  bool (*info)(const Plugin*, u32, Param*);
  bool (*get)(const Plugin*, u32, double*);
  bool (*format)(const Plugin*, u32, double, char*, u32);
  bool (*parse)(const Plugin*, u32, const char*, double*);
  void (*send)(const Plugin*, const Inputs*, const Outputs*);
};
struct HostParams {
  void (*rescan)(const Host*, u32);
  void (*clear)(const Host*, u32, u32);
  void (*flush)(const Host*);
};
struct Latency {
  u32 (*samples)(const Plugin*);
};
struct Writer {
  void* data;
  i64 (*write)(const Writer*, const void*, u64);
};
struct Reader {
  void* data;
  i64 (*read)(const Reader*, void*, u64);
};
struct State {
  bool (*save)(const Plugin*, const Writer*);
  bool (*load)(const Plugin*, const Reader*);
};
static_assert(sizeof(void*) == 4 && sizeof(Plugin) == 48 && sizeof(Version) == 12);
static_assert(sizeof(Descriptor) == 48 && sizeof(Host) == 48 && sizeof(Entry) == 24);
static_assert(sizeof(Port) == 276 && sizeof(NotePort) == 268 && sizeof(Param) == 1320);
static_assert(sizeof(Audio) == 24 && sizeof(Process) == 40 && sizeof(Change) == 48);
static_assert(sizeof(Event) == 16 && sizeof(Note) == 40 && sizeof(Midi) == 24);
inline bool same(const char* a, const char* b) {
  if (!a || !b)
    return false;
  while (*a && *a == *b) {
    ++a;
    ++b;
  }
  return *a == *b;
}
inline bool copy(char* out, u32 size, const char* s) {
  if (!out || !size || !s)
    return false;
  while (*s && size > 1) {
    *out++ = *s++;
    --size;
  }
  *out = 0;
  return *s == 0;
}
template <u32 N> inline bool copy(char (&out)[N], const char* s) { return copy(out, N, s); }
} // namespace mxcl
