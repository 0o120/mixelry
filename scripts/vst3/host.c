// mixelry's closed Windows x64 offline test host. Compile for the disposable
// guest with Steinberg's C API header. No native host runs on the user's OS.
// One reviewed device, main stereo Float32 in/out, no editor, no external I/O.
#include "vst3_c_api.h"
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <windows.h>

#define SHARE "Z:\\share\\"
#define CHANNELS 2
#define MAX_PARAMS 64
#define BLOCK 256
#define MAX_FRAMES (48000 * 60)
#define FORMAT 0x31584d56u
#define CHECK(x)                                                                                             \
  do {                                                                                                       \
    if (!(x)) {                                                                                              \
      problem = __LINE__;                                                                                    \
      return 0;                                                                                              \
    }                                                                                                        \
  } while (0)
#define OK(x) CHECK((x) == 0)
typedef Steinberg_Vst_IComponent Component;
typedef Steinberg_Vst_IAudioProcessor Processor;
typedef Steinberg_Vst_IEditController Editor;
typedef Steinberg_Vst_IParamValueQueue Queue;
typedef Steinberg_Vst_IParameterChanges Changes;
typedef struct Steinberg_Vst_ParameterInfo ParamInfo;
typedef struct Steinberg_Vst_AudioBusBuffers Bus;
typedef struct {
  Queue queue;
  unsigned key;
  double start, end, now;
} Lane;
typedef struct {
  uint32_t magic, serial, length, count;
} Packet;
typedef struct {
  uint32_t id, padding;
  double start, end;
} Value;
static int problem;
static Lane lanes[MAX_PARAMS];
static unsigned count, blockCount;
static Lane* current[MAX_PARAMS];
static Steinberg_IPluginFactory* factory;
static struct Steinberg_PClassInfo descriptor;
static const char module[] = "Z:\\app\\OpenUtility.vst3\\Contents\\x86_64-win\\OpenUtility.vst3";
static uint32_t add(void* p) {
  (void)p;
  return 2;
}
static uint32_t release(void* p) {
  (void)p;
  return 1;
}
static int identify(void* p, const char* iid, void** out, const char* type) {
  if (!memcmp(iid, Steinberg_FUnknown_iid, 16) || !memcmp(iid, type, 16)) {
    *out = p;
    return 0;
  }
  *out = NULL;
  return E_NOINTERFACE;
}
static int hostQuery(void* p, const char* iid, void** out) {
  return identify(p, iid, out, Steinberg_Vst_IHostApplication_iid);
}
static int queueQuery(void* p, const char* iid, void** out) {
  return identify(p, iid, out, Steinberg_Vst_IParamValueQueue_iid);
}
static int changesQuery(void* p, const char* iid, void** out) {
  return identify(p, iid, out, Steinberg_Vst_IParameterChanges_iid);
}
static int name(void* p, Steinberg_Vst_String128 out) {
  memcpy(out, L"mixelry offline lab", sizeof(L"mixelry offline lab"));
  return 0;
}
static int unsupported(void* p, char* a, char* b, void** out) {
  *out = NULL;
  return E_NOINTERFACE;
}
static Steinberg_Vst_IHostApplicationVtbl api = {hostQuery, add, release, name, unsupported};
static Steinberg_Vst_IHostApplication app = {&api};

static unsigned paramId(void* p) { return ((Lane*)p)->key; }
static int one(void* p) { return 1; }
static int points(void* p, int i, int* offset, double* value) {
  if (i)
    return 1;
  *offset = 0;
  *value = ((Lane*)p)->now;
  return 0;
}
static int rejectPoint(void* p, int offset, double value, int* index) { return 1; }
static Steinberg_Vst_IParamValueQueueVtbl qv = {queueQuery, add, release, paramId, one, points, rejectPoint};
static int num(void* p) { return (int)blockCount; }
static Queue* get(void* p, int i) { return (unsigned)i < blockCount ? &current[i]->queue : NULL; }
static Queue* reject(void* p, const unsigned* id, int* index) { return NULL; }
static Steinberg_Vst_IParameterChangesVtbl ev = {changesQuery, add, release, num, get, reject};
static Changes changes = {&ev};
static int create(Component** c, Processor** dsp, Editor** ctrl) {
  OK(factory->lpVtbl->createInstance(factory, descriptor.cid, Steinberg_Vst_IComponent_iid, (void**)c));
  OK((*c)->lpVtbl->initialize(*c, (void*)&app));
  OK((*c)->lpVtbl->queryInterface(*c, Steinberg_Vst_IAudioProcessor_iid, (void**)dsp));
  OK((*c)->lpVtbl->queryInterface(*c, Steinberg_Vst_IEditController_iid, (void**)ctrl));
  return 1;
}
static void dispose(Component* c, Processor* dsp, Editor* ctrl) {
  ctrl->lpVtbl->release(ctrl);
  dsp->lpVtbl->release(dsp);
  c->lpVtbl->terminate(c);
  c->lpVtbl->release(c);
}
static void caption(FILE* file, Steinberg_Vst_String128 text) {
  char name[520] = {0};
  text[127] = 0;
  WideCharToMultiByte(CP_UTF8, 0, (wchar_t*)text, -1, name, 519, NULL, NULL);
  for (char* s = name; *s; s++)
    if ((unsigned char)*s < 32)
      *s = ' ';
  fputs(name, file);
}
static int catalog(void) {
  CHECK(factory && factory->lpVtbl->countClasses(factory) >= 1);
  OK(factory->lpVtbl->getClassInfo(factory, 0, &descriptor));
  CHECK(!strcmp(descriptor.name, "Open Utility") && !strcmp(descriptor.category, "Audio Module Class"));
  Component* c = NULL;
  Processor* dsp = NULL;
  Editor* ctrl = NULL;
  CHECK(create(&c, &dsp, &ctrl));
  count = ctrl->lpVtbl->getParameterCount(ctrl);
  CHECK(count > 0 && count <= MAX_PARAMS);
  FILE* f = fopen(SHARE "params", "wb");
  CHECK(f);
  for (unsigned i = 0; i < count; i++) {
    ParamInfo p = {0};
    OK(ctrl->lpVtbl->getParameterInfo(ctrl, i, &p));
    lanes[i].queue.lpVtbl = &qv;
    lanes[i].key = p.id;
    fprintf(f, "%u\t%d\t%.15g\t", p.id, p.stepCount, p.defaultNormalizedValue);
    caption(f, p.title);
    const unsigned n = p.stepCount > 0 && p.stepCount <= 64 ? (unsigned)p.stepCount : 100;
    for (unsigned j = 0; j <= n; j++) {
      Steinberg_Vst_String128 value = {0};
      if (ctrl->lpVtbl->getParamStringByValue(ctrl, p.id, (double)j / n, value) != 0)
        value[0] = 0;
      fputc('\t', f);
      caption(f, value);
    }
    fputc('\n', f);
  }
  CHECK(!ferror(f));
  CHECK(fclose(f) == 0);
  dispose(c, dsp, ctrl);
  return 1;
}
static int pass(unsigned serial, FILE* request) {
  Packet h = {0};
  CHECK(fread(&h, sizeof(h), 1, request) == 1 && h.magic == FORMAT && h.serial == serial && h.length > 0 &&
        h.length <= MAX_FRAMES && h.count == count);
  for (unsigned i = 0; i < count; i++) {
    Value p = {0};
    CHECK(fread(&p, sizeof(p), 1, request) == 1 && p.id == lanes[i].key && isfinite(p.start) &&
          isfinite(p.end) && p.start >= 0 && p.start <= 1 && p.end >= 0 && p.end <= 1);
    lanes[i].start = p.start;
    lanes[i].end = p.end;
  }
  const unsigned n = h.length;
  float* audio = (float*)malloc(2 * n * sizeof(float));
  CHECK(audio && fread(audio, sizeof(float), 2 * n, request) == 2 * n);
  Component* c = NULL;
  Processor* dsp = NULL;
  Editor* ctrl = NULL;
  CHECK(create(&c, &dsp, &ctrl));
  struct Steinberg_Vst_ProcessSetup setup = {2, 0, BLOCK, 48000.};
  Steinberg_Vst_SpeakerArrangement stereo = 3;
  OK(dsp->lpVtbl->setBusArrangements(dsp, &stereo, 1, &stereo, 1));
  OK(dsp->lpVtbl->setupProcessing(dsp, &setup));
  OK(c->lpVtbl->activateBus(c, 0, 0, 0, 1));
  OK(c->lpVtbl->activateBus(c, 0, 1, 0, 1));
  OK(c->lpVtbl->setActive(c, 1));
  CHECK(dsp->lpVtbl->getLatencySamples(dsp) == 0);
  OK(dsp->lpVtbl->setProcessing(dsp, 1));
  float scratch[2][BLOCK], *a[2], *b[] = {scratch[0], scratch[1]};
  Bus input = {.numChannels = CHANNELS, .Steinberg_Vst_AudioBusBuffers_channelBuffers32 = a};
  Bus output = {.numChannels = CHANNELS, .Steinberg_Vst_AudioBusBuffers_channelBuffers32 = b};
  struct Steinberg_Vst_ProcessData data = {.processMode = 2,
                                           .symbolicSampleSize = 0,
                                           .numInputs = 1,
                                           .numOutputs = 1,
                                           .inputs = &input,
                                           .outputs = &output,
                                           .inputParameterChanges = &changes};
  for (unsigned at = 0; at < n; at += BLOCK) {
    unsigned frames = n - at < BLOCK ? n - at : BLOCK;
    blockCount = 0;
    for (unsigned i = 0; i < count; i++) {
      Lane* lane = lanes + i;
      double value =
          lane->start + (lane->end - lane->start) * (n > BLOCK ? (double)at / ((n - 1) / BLOCK * BLOCK) : 0);
      if (!at || lane->now != value) {
        lane->now = value;
        current[blockCount++] = lane;
      }
    }
    data.numSamples = (int)frames;
    input.silenceFlags = output.silenceFlags = 0;
    a[0] = audio + at;
    a[1] = audio + n + at;
    OK(dsp->lpVtbl->process(dsp, &data));
    for (int s = 0; s < 2; s++)
      memcpy(a[s], b[s], frames * sizeof(float));
  }
  OK(dsp->lpVtbl->setProcessing(dsp, 0));
  OK(c->lpVtbl->setActive(c, 0));
  dispose(c, dsp, ctrl);
  char path[64];
  snprintf(path, sizeof(path), SHARE "output%u", serial);
  FILE* result = fopen(path, "wb");
  CHECK(result && fwrite(&h, sizeof(h), 1, result) == 1 &&
        fwrite(audio, sizeof(float), 2 * n, result) == 2 * n);
  CHECK(fclose(result) == 0);
  free(audio);
  return 1;
}
static int status(unsigned serial, int code) {
  char path[64];
  snprintf(path, sizeof(path), SHARE "status%u", serial);
  FILE* f = fopen(path, "wb");
  if (!f)
    return 0;
  fprintf(f, "%u %d\n", serial, code);
  return fclose(f) == 0;
}
static void forget(unsigned serial) {
  char path[64];
  snprintf(path, sizeof(path), SHARE "status%u", serial);
  remove(path);
  snprintf(path, sizeof(path), SHARE "output%u", serial);
  remove(path);
}
int main(void) {
  HMODULE h = LoadLibraryA(module);
  if (!h) {
    status(0, -1);
    return 1;
  }
  _Bool (*enter)(void) = (void*)GetProcAddress(h, "InitDll");
  _Bool (*leave)(void) = (void*)GetProcAddress(h, "ExitDll");
  Steinberg_IPluginFactory* (*acquire)(void) = (void*)GetProcAddress(h, "GetPluginFactory");
  if (!acquire || (enter && !enter())) {
    status(0, -2);
    return 1;
  }
  factory = acquire();
  if (!catalog()) {
    status(0, problem);
    return 1;
  }
  if (!status(0, 0))
    return 1;
  for (unsigned serial = 1; serial <= 128; serial++) {
    char path[64];
    snprintf(path, sizeof(path), SHARE "input%u", serial);
    FILE* request;
    while (!(request = fopen(path, "rb")))
      Sleep(60);
    forget(serial - 1);
    int good = pass(serial, request);
    fclose(request);
    remove(path);
    if (!status(serial, good ? 0 : problem) || !good)
      return 1;
  }
  factory->lpVtbl->release(factory);
  if (leave)
    leave();
  FreeLibrary(h);
  return 0;
}
