// Typed function references for WebAssembly.Table. The plug-in does not
// share this module's memory. All pointer access is checked by the host.
using Ptr = unsigned;
using Count = unsigned long long;
namespace {
extern "C" {
Ptr mx_query(Ptr host, Ptr name);
void mx_restart(Ptr host);
void mx_wake(Ptr host);
void mx_callback(Ptr host);
Ptr mx_main(Ptr host);
Ptr mx_audio(Ptr host);
Ptr mx_size(Ptr list);
Ptr mx_get(Ptr list, Ptr index);
Ptr mx_push(Ptr list, Ptr event);
void mx_rescan(Ptr host, Ptr flags);
void mx_clear(Ptr host, Ptr id, Ptr flags);
void mx_flush(Ptr host);
void mx_changed(Ptr host);
void mx_log(Ptr host, int level, Ptr message);
long long mx_read(Ptr stream, Ptr data, Count size);
long long mx_write(Ptr stream, Ptr data, Count size);
}
} // namespace
extern "C" {
Ptr query(Ptr host, Ptr name) { return mx_query(host, name); }
void restart(Ptr host) { mx_restart(host); }
void wake(Ptr host) { mx_wake(host); }
void callback(Ptr host) { mx_callback(host); }
Ptr main_thread(Ptr host) { return mx_main(host); }
Ptr audio_thread(Ptr host) { return mx_audio(host); }
Ptr event_size(Ptr list) { return mx_size(list); }
Ptr event_get(Ptr list, Ptr index) { return mx_get(list, index); }
Ptr event_push(Ptr list, Ptr event) { return mx_push(list, event); }
void rescan(Ptr host, Ptr flags) { mx_rescan(host, flags); }
void clear(Ptr host, Ptr id, Ptr flags) { mx_clear(host, id, flags); }
void flush(Ptr host) { mx_flush(host); }
void changed(Ptr host) { mx_changed(host); }
void log_message(Ptr host, int level, Ptr message) { mx_log(host, level, message); }
long long read_stream(Ptr stream, Ptr data, Count size) { return mx_read(stream, data, size); }
long long write_stream(Ptr stream, Ptr data, Count size) { return mx_write(stream, data, size); }
}
