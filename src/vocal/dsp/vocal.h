#pragma once

// mixelry monophonic pitch correction. Freestanding C++17, one fixed-size
// state per stereo stream. No pointers into the object survive a sample.
namespace mxv {
inline double abs(double x) {
  return __builtin_fabs(x);
}
inline double min(double a, double b) {
  return a < b ? a : b;
}
inline double max(double a, double b) {
  return a > b ? a : b;
}
inline double clamp(double v, double lo, double hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}
inline double control(double v, double lo, double hi, double fallback) {
  return __builtin_isfinite(v) ? clamp(v, lo, hi) : fallback;
}
inline double finite(double v) {
  return abs(v) <= 3.4028234663852886e38 ? v : 0;
}
inline double flush(double v) {
  return abs(v) < 1e-28 ? 0 : v;
}
inline double approach(double v, double goal, double step) {
  return abs(goal - v) < 1e-13 ? goal : v + step * (goal - v);
}
inline double unit(double x) {
  return x - __builtin_floor(x);
}
inline double centered(double x) {
  return x - __builtin_floor(x + 0.5);
}
inline double smooth(double t) {
  return t * t * (3 - 2 * t);
}

// Range-reduce before evaluating the odd expansion of ln(a). No imported
// math functions. Called only on bounded, positive voiced observations.
inline double pitch(double hz) {
  double a = hz / 440;
  int n = 0;
  while (a > 1.41421356237) {
    a *= 0.5;
    ++n;
  }
  while (a < 0.70710678118) {
    a *= 2;
    --n;
  }
  const double z = (a - 1) / (a + 1), q = z * z;
  const double h = 1 + q * (1.0 / 3 + q * (1.0 / 5 + q * (1.0 / 7 + q * (1.0 / 9 + q / 11))));
  return 6900 + n * 1200 + z * h * 3462.468098133512;
}

inline double ratio(double cents) {
  const double x = cents * 0.0005776226504666211;
  const double a = 1.0 / 720 + x * (1.0 / 5040 + x / 40320);
  return 1 + x * (1 + x * (0.5 + x * (1.0 / 6 + x * (1.0 / 24 + x * (1.0 / 120 + x * a)))));
}

struct Biquad {
  double b, a1, a2, z1, z2;
  void prepare(double rate, double inverseQ) {
    const double x = 5969.026041820607 / rate; // pi * 1900
    const double u = x * x, k = x * (1 + u * (1.0 / 3 + u * (2.0 / 15 + u * 17.0 / 315)));
    const double n = 1 / (1 + inverseQ * k + k * k);
    b = k * k * n;
    a1 = 2 * (k * k - 1) * n;
    a2 = (1 - inverseQ * k + k * k) * n;
  }
  double filter(double v) {
    const double x = b * v, y = x + z1;
    z1 = flush(2 * x - a1 * y + z2);
    z2 = flush(x - a2 * y);
    return y;
  }
};

struct Tracker {
  static constexpr int N = 1024;
  static constexpr int LAGS = 384;
  // Mirroring keeps the rolling correlation inner loop contiguous.
  double samples[2 * N], energy[N], cross[LAGS], score[LAGS];
  Biquad first[2], second[2], bass1, bass2;
  double bias[2], power[2], dc, rate, total, broadband, fast, slope, prev[2], edge;
  int stride, span, lags, counter, index, channel, hop, next;

  void prepare(double sr) {
    stride = int(sr / 12000 + 0.5);
    rate = sr / stride;
    dc = 132.0 / sr;
    edge = (11625.0 / sr) * (11625.0 / sr);
    span = int(rate * 0.018 + 0.5);
    lags = int(rate / 39.0) + 4;
    hop = int(rate * 0.00275 + 0.5);
    for (int i = 0; i < 2; ++i) {
      first[i].prepare(sr, 1.84775906502257);
      second[i].prepare(sr, 0.76536686473018);
    }
    bass1.prepare(rate * (1900.0 / 600), 1.84775906502257);
    bass2.prepare(rate * (1900.0 / 600), 0.76536686473018);
  }
  double analyse(int c, double x) {
    bias[c] = flush(bias[c] + dc * (x - bias[c]));
    return second[c].filter(first[c].filter(x - bias[c]));
  }
  bool push(double l, double r) {
    const double a = analyse(0, l), b = analyse(1, r);
    broadband = flush(broadband + (l * l + r * r - broadband) * (0.025 / stride));
    // An out-of-band whistle can appear periodic at a lower harmonic
    // after decimation. Reject it using the native-rate spectral moment.
    const double da = a - prev[0], db = b - prev[1];
    fast = flush(fast + (a * a + b * b - fast) * (0.025 / stride));
    slope = flush(slope + (da * da + db * db - slope) * (0.025 / stride));
    prev[0] = a;
    prev[1] = b;
    if (++counter < stride)
      return false;
    counter = 0;
    power[0] = flush(power[0] * 0.975 + a * a * 0.025);
    power[1] = flush(power[1] * 0.975 + b * b * 0.025);
    if (power[1 - channel] > power[channel] * 9)
      channel = 1 - channel;
    const double raw = channel ? b : a;
    // Weight low harmonics more strongly than the moving formant band.
    // A direct residual keeps upper voices measurable on the same clock.
    const double x = 0.08 * raw + 0.92 * bass2.filter(bass1.filter(raw));
    index = (index + 1) & (N - 1);
    const int k = N + index;
    const double old = samples[k - span];
    samples[index] = samples[k] = x;
    total = max(0, total + (x * x - old * old));
    energy[index] = total;
    if (total > 1e-26 || x != 0 || old != 0) {
      for (int i = 1; i <= lags; ++i)
        cross[i] += x * samples[k - i] - old * samples[k - span - i];
    }
    if (++next < hop)
      return false;
    next = 0;
    return true;
  }
  // Normalized periodic similarity. Refine a sampled maximum with a
  // five-point polynomial to avoid systematic bias in short periods.
  static double refine(const double* values, int i, double& value) {
    const double a = values[i - 2], b = values[i - 1], c = values[i], d = values[i + 1], e = values[i + 2];
    const double g = (a - 8 * b + 8 * d - e) / 12;
    const double h = (-a + 16 * b - 30 * c + 16 * d - e) / 24;
    const double j = (-a + 2 * b - 2 * d + e) / 12;
    const double m = (a - 4 * b + 6 * c - 4 * d + e) / 24;
    double x = 0;
    for (int k = 0; k < 3; ++k) {
      const double slope = g + x * (2 * h + x * (3 * j + x * 4 * m));
      const double curve = 2 * h + x * (6 * j + x * 12 * m);
      if (curve > -1e-10)
        break;
      x = clamp(x - slope / curve, -0.55, 0.55);
    }
    value = min(1, c + x * (g + x * (h + x * (j + x * m))));
    return i + x;
  }
  double find(double& confidence) {
    confidence = 0;
    if (total < span * 2e-11 || power[channel] < 1e-13 || power[channel] < broadband * 0.018 ||
        slope > fast * edge)
      return 0;
    const int k = index + N;
    for (int i = 1; i <= lags; ++i) {
      const double sum = total + energy[(k - i) & (N - 1)];
      score[i] = clamp(2 * cross[i] / sum, -1, 1);
    }
    double best = 0, period = 0;
    // A later multiple must be demonstrably better than the shortest
    // credible peak. Perfect sinusoids therefore retain their fundamental.
    for (int i = 3; i <= lags - 2; ++i) {
      if (score[i] < 0.35 || score[i] < score[i - 1] || score[i] <= score[i + 1])
        continue;
      double quality;
      const double candidate = refine(score, i, quality);
      if (!period || quality > best + 0.020) {
        best = quality;
        period = candidate;
      }
      if (best > 0.981)
        break;
    }
    confidence = best;
    return period > 0 ? rate / period : 0;
  }
};

struct Stereo {
  double l, r;
};
inline Stereo blend(Stereo a, Stereo b, double m) {
  return {a.l + (b.l - a.l) * m, a.r + (b.r - a.r) * m};
}

// Offline constant evaluation only. Keep the anti-alias kernel in native
// static data so an upward, formant-following correction needs no setup
// and audio-thread calls never depend on an imported trig implementation.
struct LowPassBank {
  static constexpr int Bands = 5, Phases = 12, Taps = 44, Half = Taps / 2;
  float data[Bands][Phases + 1][Taps];
  static constexpr double sinPi(double v) {
    const int n = int(v + 32.5) - 32;
    const double t = (v - n) * 3.141592653589793, s = t * t;
    const double p = 1.0 / 362880 + s * (-1.0 / 39916800 + s / 6227020800.0);
    const double y = t * (1 + s * (-1.0 / 6 + s * (1.0 / 120 + s * (-1.0 / 5040 + s * p))));
    return (n & 1) ? -y : y;
  }
  constexpr LowPassBank() : data{} {
    for (int k = 0; k < Bands; k++) {
      const double cutoff = 0.5 / (1 + 0.105 * k) - 0.068;
      for (int p = 0; p <= Phases; p++) {
        double total = 0;
        for (int i = 0; i < Taps; i++) {
          const double x = i - (Half - 1) - double(p) / Phases;
          const double window = 0.42 + 0.5 * sinPi(0.5 + x / Half) + 0.08 * sinPi(0.5 + 2 * x / Half);
          const double c = window * (x == 0 ? 2 * cutoff : sinPi(x * 2 * cutoff) / (3.141592653589793 * x));
          total += c;
          data[k][p][i] = float(c);
        }
        for (int i = 0; i < Taps; i++)
          data[k][p][i] /= total;
      }
    }
  }
};
inline constexpr LowPassBank upward{};

struct Kernel {
  static constexpr int N = 4096;
  static constexpr int MASK = N - 1;
  Stereo ring[N];
  Tracker tracker;
  double hz, cents, confidence;
  double rate, period, targetPeriod, phase, difference;
  double pulse, peakPhase, pull;
  double center, note, deviation, biasCorrection, pitchCorrection;
  double mix, voice, intensity, retain, shape, protection;
  double releaseMix, releaseCents;
  int release, releaseTime;
  double power, error, rise, fall, quick, response, decay;
  double lastPitch, pendingPitch, upper, lower, extreme;
  int delay, cursor, quiet, bad, jump, noteMask, peakLook, primed;
  int direction, upperAge, lowerAge, stable;
  int silence, sleepAfter;
  double tentativePitch;
  int tentative;
  double attackLevel, attackCurve, attackDecay, changeL, changeR;
  double guardDepth, guardStep;
  int guardWait, guardHold;
  static int latency(double rate) {
    if (!(rate >= 32000 && rate <= 96000) || int(rate) != rate)
      return 0;
    return (int(rate) * 16 + 999) / 1000;
  }
  void reset(double sr) {
    __builtin_memset(this, 0, sizeof(*this));
    delay = latency(sr);
    if (!delay)
      return;
    rate = sr;
    tracker.prepare(rate);
    period = targetPeriod = rate / 220;
    rise = 1 / (0.003 * rate);
    fall = 1 / (0.00125 * rate);
    releaseTime = (int(sr) * 4 + 999) / 1000;
    quick = 1 / (1 + 0.001 * rate);
    decay = 1 / (1 + 0.00065 * rate);
    peakLook = int(rate * 0.0018);
    sleepAfter = int(rate * 0.625);
    attackDecay = 1 - 1 / (0.046 * rate);
  }
  static bool allowed(int mask, int key) { return (mask & (1 << (key % 12))) != 0; }
  static double nearest(double c, int mask) {
    const int base = int(c * 0.01 + 0.5);
    int best = base;
    double distance = 1e6;
    for (int i = base - 6; i <= base + 6; ++i) {
      const double diff = abs(100.0 * i - c);
      if (allowed(mask, i) && diff < distance) {
        best = i;
        distance = diff;
      }
    }
    return best * 100.0;
  }
  // Place the pitch-synchronous overlap centers near glottal excitation.
  // One common landmark and one set of read heads process both channels.
  double landmark(int position, double p) const {
    double best = -1;
    int offset = 0;
    const int n = int(p + 0.5);
    for (int i = 0; i < n; ++i) {
      const Stereo x = ring[(position - i) & MASK];
      const Stereo y = ring[(position - i - 1) & MASK];
      const double weight = abs(x.l - 0.93 * y.l) + abs(x.r - 0.93 * y.r);
      if (weight > best) {
        best = weight;
        offset = i;
      }
    }
    return offset / p;
  }
  // At the top of the voice range an entire cycle can occupy only seven
  // analysis samples. Resolve a promising peak on the original grid using
  // a sparse set of native-sample differences, not a second pitch search.
  double finePeriod(double coarse) const {
    const int lag = int(coarse + 0.5);
    if (lag < 4 || lag > int(rate / 300))
      return coarse;
    double y[5] = {}, reference = 0;
    int at = cursor - 1;
    for (int n = 0; n < tracker.span; n++, at -= tracker.stride) {
      const Stereo a = ring[at & MASK];
      reference += a.l * a.l + a.r * a.r;
      for (int i = 0; i < 5; i++) {
        const Stereo b = ring[(at - lag + 2 - i) & MASK];
        const double x = a.l - b.l, y0 = a.r - b.r;
        y[i] -= x * x + y0 * y0;
      }
    }
    if (reference < 1e-15)
      return coarse;
    for (int i = 0; i < 5; i++)
      y[i] /= reference;
    double quality;
    const double f = lag + Tracker::refine(y, 2, quality) - 2;
    return quality > -0.025 && abs(f - coarse) < 0.23 ? f : coarse;
  }
  double periodicity(double p) const {
    // A narrow analysis filter can turn a short random burst into a
    // convincing low note. Validate new or uncertain locks on full-band
    // samples at the proposed fractional period, across both channels.
    const int lag = int(p);
    double total = 1e-18, diff = 0;
    int pos = cursor - 1;
    const int n = int(min(tracker.span * tracker.stride, N - lag - 2));
    for (int j = 0; j < n; j++, pos--) {
      const Stereo a = ring[pos & MASK];
      const Stereo b = blend(ring[(pos - lag) & MASK], ring[(pos - lag - 1) & MASK], p - lag);
      const double x = a.l - b.l, y = a.r - b.r;
      total += a.l * a.l + a.r * a.r + b.l * b.l + b.r * b.r;
      diff += x * x + y * y;
    }
    return total > n * 1e-12 ? 1 - diff / total : 0;
  }
  void measure(int pos, int mask, double low, double high) {
    double detected = tracker.find(confidence);
    if (detected > 320 && detected < 1700 && confidence > 0.88)
      detected = rate / finePeriod(rate / detected);
    // The first few milliseconds of a low vowel can contain a single
    // damped formant. Demand better evidence before locking a high note.
    double floor = voice ? 0.48 + protection * 0.21 : 0.70 + protection * 0.16;
    if (!voice && detected > 700)
      floor = max(floor, 0.94);
    if (detected > 39 && confidence >= floor && (!voice || confidence < 0.82)) {
      const double p = rate / detected;
      const double raw = periodicity(p);
      if (raw < (voice ? 0.095 : 0.38))
        confidence = 0;
      if (!voice && confidence > 0 && tracker.fast > 1e-14) {
        // At a hard release, a shorter high tone can line up at several
        // periods. A native partial that repeats just as well at a shorter
        // lag is evidence against starting a new lower voice.
        const double multiple = __builtin_sqrt(tracker.slope / tracker.fast) * p / 6.283185307179586;
        if (multiple > 1.7 && multiple < 8.3) {
          const int harmonic = int(multiple + 0.5);
          if (abs(harmonic - multiple) < 0.28 && periodicity(p / harmonic) > max(0.79, raw - 0.01))
            confidence = 0;
        }
      }
    }
    if (detected < low * 0.998 || detected > high * 1.002 || confidence < floor) {
      if (detected < low * 0.998 || detected > high * 1.002)
        confidence = 0;
      if (bad < 2)
        ++bad;
      if (bad >= 2) {
        voice = 0;
        hz = 0;
      }
      if (!voice)
        confidence = 0;
      tentative = jump = 0;
      return;
    }
    const double observed = pitch(detected);
    const bool start = !voice;
    if (start && confidence < 0.935) {
      // A weak candidate must persist beyond a random short correlation
      // maximum. High-confidence vowels still acquire on their first hop.
      if (!tentative || abs(observed - tentativePitch) > 46) {
        tentativePitch = observed;
        tentative = 1;
      } else
        ++tentative;
      if (tentative < (confidence < 0.88 ? 6 : 4)) {
        confidence = 0;
        return;
      }
    }
    tentative = 0;
    if (!start && abs(observed - lastPitch) > 85) {
      if (!jump || abs(observed - pendingPitch) > 60) {
        pendingPitch = observed;
        jump = 1;
        return;
      }
    }
    const bool restart = start || (jump && abs(observed - lastPitch) > 400);
    const bool attack = start || jump || abs(observed - center) > 84;
    if (attack || abs(observed - lastPitch) > 0.45)
      stable = 0;
    else if (stable < 200)
      ++stable;
    bad = jump = 0;
    hz = detected;
    voice = 1;
    lastPitch = observed;
    targetPeriod = rate / clamp(detected, 40, 1600);
    double keyCenter;
    double hysteresis = 19;
    if (attack) {
      center = keyCenter = extreme = observed;
      upperAge = lowerAge = 160;
      direction = 0;
      if (restart) {
        period = targetPeriod;
        phase = landmark(pos, period);
        pulse = pull = peakPhase = difference = 0;
        biasCorrection = pitchCorrection = 0;
      }
    } else {
      // Keep cyclic deviations separate from the note's center. A sustained
      // trill near a scale midpoint must not select its neighbor twice per
      // cycle. Discard old turns after a glide or a new attack.
      if (upperAge < 160)
        ++upperAge;
      if (lowerAge < 160)
        ++lowerAge;
      if (direction >= 0 && observed < extreme - 3.5) {
        upper = extreme;
        upperAge = 0;
        extreme = observed;
        direction = -1;
      } else if (direction <= 0 && observed > extreme + 3.5) {
        lower = extreme;
        lowerAge = 0;
        extreme = observed;
        direction = 1;
      } else if ((direction > 0 && observed > extreme) || (direction < 0 && observed < extreme)) {
        extreme = observed;
      }
      const double width = upper - lower;
      if (stable >= 8 && confidence > 0.96) {
        // Once a pitch actually settles, discard the orientation of its
        // onset. Hysteresis alone could strand an otherwise steady voice
        // on the wrong side of an exact scale midpoint.
        center += 0.32 * (observed - center);
        keyCenter = observed;
        hysteresis = 0.18;
        if (stable >= 18)
          upperAge = lowerAge = 160;
      } else if (upperAge < 124 && lowerAge < 124 && width > 12 && width < 155 && observed < upper + 15 &&
                 observed > lower - 15) {
        keyCenter = (upper + lower) * 0.5;
        center += 0.11 * (keyCenter - center);
        hysteresis = 4;
      } else {
        const double delta = observed - center;
        center += delta * (abs(delta) > 56 ? 0.14 : 0.024);
        keyCenter = center;
      }
    }
    const double next = nearest(keyCenter, mask);
    if (attack || noteMask != mask || abs(next - keyCenter) + hysteresis < abs(note - keyCenter))
      note = next;
    noteMask = mask;
    deviation = observed - center;
  }
  // Six-point Lagrange interpolation keeps high harmonics on the same
  // fractional grid in both channels. The ring is large enough for a
  // full 40 Hz period behind the delayed read position at 96 kHz.
  Stereo interpolate(int position, double offset, double extra) const {
    const int n = int(__builtin_floor(offset));
    const int at = position + n;
    const double u = offset - n;
    Stereo filtered{0, 0};
    if (extra > 0.00001) {
      const double bandwidth = min(3.99999, extra / 0.105);
      const int band = int(bandwidth), ph = int(min(u * LowPassBank::Phases, LowPassBank::Phases - 1));
      const double x = bandwidth - band, y = u * LowPassBank::Phases - ph;
      const float *f0 = upward.data[band][ph], *f1 = upward.data[band][ph + 1];
      const float *f2 = upward.data[band + 1][ph], *f3 = upward.data[band + 1][ph + 1];
      for (int i = 0; i < LowPassBank::Taps; i++) {
        const double a = f0[i] + y * (f1[i] - f0[i]), b = f2[i] + y * (f3[i] - f2[i]);
        const double coeff = a + x * (b - a);
        const Stereo frame = ring[(at - LowPassBank::Half + 1 + i) & MASK];
        filtered.l += frame.l * coeff;
        filtered.r += frame.r * coeff;
      }
      if (extra >= 0.012)
        return filtered;
    }
    const double a = u + 2, b = u + 1, c = u - 1, d = u - 2, e = u - 3;
    const double l = b * u * c * d, r = a * b * c * d;
    const double k0 = -l * e / 120, k1 = a * u * c * d * e / 24;
    const double k2 = -r * e / 12, k3 = a * b * u * d * e / 12;
    const double k4 = -a * b * u * c * e / 24, k5 = a * l / 120;
    const Stereo x0 = ring[(at - 2) & MASK], x1 = ring[(at - 1) & MASK], x2 = ring[at & MASK];
    const Stereo x3 = ring[(at + 1) & MASK], x4 = ring[(at + 2) & MASK], x5 = ring[(at + 3) & MASK];
    const Stereo out{x0.l * k0 + x1.l * k1 + x2.l * k2 + x3.l * k3 + x4.l * k4 + x5.l * k5,
                     x0.r * k0 + x1.r * k1 + x2.r * k2 + x3.r * k3 + x4.r * k4 + x5.r * k5};
    return extra > 0.00001 ? blend(out, filtered, smooth(extra / 0.012)) : out;
  }
  Stereo read(int pos, double cycles, double extra) const {
    const double x = centered(cycles);
    const Stereo first = interpolate(pos, x * period, extra);
    if (abs(x) <= 0.40)
      return first;
    const Stereo second = interpolate(pos, (x > 0 ? x - 1 : x + 1) * period, extra);
    return blend(first, second, 0.5 * smooth((abs(x) - 0.40) * 10));
  }
  static Stereo overlap(Stereo a, Stereo b, double u, double q) {
    // Small corrections use sine interpolation weights. This preserves a
    // pure fundamental instead of imprinting the grain window on it. The
    // small-angle expansion is faded out before larger shifts could boost
    // the high harmonics or amplify DC.
    const double h = smooth(clamp((abs(q) - 0.035) * 10, 0, 1));
    if (h == 1)
      return blend(a, b, smooth(u));
    const double v = 1 - u, p = 39.47841760435743 * q * q;
    const double x = v * (1 + (1 - v * v) * p * (1.0 / 6 + (7 - 3 * v * v) * p / 360));
    const double y = u * (1 + (1 - u * u) * p * (1.0 / 6 + (7 - 3 * u * u) * p / 360));
    const double w = smooth(u);
    const double c = x + (1 - w - x) * h, d = y + (w - y) * h;
    return {a.l * c + b.l * d, a.r * c + b.r * d};
  }
  double reliability(int pos) {
    // The short decision window sits just ahead of the delayed sample.
    // Abruptly aperiodic consonants can return to dry before the slower
    // fundamental tracker loses lock.
    const int at = pos + peakLook;
    const Stereo a = ring[at & MASK];
    const int p = int(period);
    const Stereo b = blend(ring[(at - p) & MASK], ring[(at - p - 1) & MASK], period - p);
    const double dx = a.l - b.l, dy = a.r - b.r;
    power = flush(power + decay * (a.l * a.l + a.r * a.r + b.l * b.l + b.r * b.r - power));
    error = flush(error + decay * (dx * dx + dy * dy - error));
    const double quality = 1 - error / (power + 1e-18);
    return clamp((quality - (0.04 + protection * 0.29)) * 4, 0, 1);
  }
  double guardAttack(Stereo in, Stereo last) {
    // A short aperiodic attack can enter a moving read head before the
    // local voicing test sees it. Detect exceptional curvature on arrival,
    // then shield the entire affected grain support around the dry event.
    // Held peaks distinguish a new edge from repeated vocal excitations.
    const double l = in.l - last.l, r = in.r - last.r;
    const double curve = max(abs(l - changeL), abs(r - changeR));
    changeL = l;
    changeR = r;
    if ((voice || mix > 0) && protection > 0.001 && curve > 1e-8 &&
        curve > attackCurve * (6.0 - 3.4 * protection) && curve > attackLevel * (0.16 - 0.10 * protection)) {
      const int reach = int(min(rate * 0.015, 0.68 * max(period, targetPeriod))) + 24;
      const int runway = delay - reach;
      const int wait = int(max(0, runway - rate * 0.002));
      const double step = 1.0 / (runway - wait);
      guardWait = guardHold ? int(min(guardWait, wait)) : wait;
      guardStep = guardHold ? max(step, guardStep) : step;
      guardHold = int(max(guardHold, delay + reach + 1));
    }
    attackLevel = max(max(abs(in.l), abs(in.r)), attackLevel * attackDecay);
    attackCurve = max(curve, attackCurve * attackDecay);
    if (guardHold) {
      --guardHold;
      if (guardWait)
        --guardWait;
      else
        guardDepth = min(1, guardDepth + guardStep);
    } else if (guardDepth > 0)
      guardDepth = max(0, guardDepth - rise);
    return guardDepth == 1 ? 0 : smooth(1 - guardDepth);
  }
  template <class Sample>
  void process(Sample* left, Sample* right, int count, int mask, double amount, double speed, double vibrato,
               double formant, double protect, double low, double high, double wet) {
    if (!left || !right || count <= 0)
      return;
    if (!delay) {
      for (int i = 0; i < count; ++i) {
        left[i] = finite(left[i]);
        right[i] = finite(right[i]);
      }
      return;
    }
    mask &= 4095;
    amount = control(amount, 0, 1, 0);
    speed = control(speed, 0, 200, 35);
    vibrato = control(vibrato, 0, 1, 1);
    formant = control(formant, 0, 1, 1);
    protect = control(protect, 0, 1, 1);
    low = control(low, 40, 180, 65);
    high = control(high, 320, 1600, 1100);
    wet = control(wet, 0, 1, 0);
    const double slew = 1 / (1 + rate * (0.00065 + speed * 0.0004342944819));
    if (mask && mask != noteMask && voice) {
      note = nearest(center, mask);
      noteMask = mask;
    }
    const bool bypass = !mask || !amount || !wet;
    if (!bypass)
      release = 0;
    else if (!release && mix > 0) {
      release = releaseTime;
      releaseMix = mix;
      releaseCents = cents;
    }
    for (int i = 0; i < count; ++i) {
      const Stereo input{finite(left[i]), finite(right[i])};
      // Large projects may leave many armed strips idle. Skip analysis only
      // after the entire delay and all detector filters have drained. The
      // trigger is sample based so host block boundaries remain irrelevant.
      if (input.l == 0 && input.r == 0) {
        if (silence < sleepAfter)
          ++silence;
        else if (!voice && !mix) {
          primed = 0;
          left[i] = right[i] = 0;
          continue;
        }
      } else
        silence = 0;
      if (!primed) {
        primed = 1;
        intensity = amount;
        retain = vibrato;
        shape = formant;
        protection = protect;
        response = slew;
      }
      ring[cursor] = input;
      const int pos = (cursor - delay) & MASK;
      cursor = (cursor + 1) & MASK;
      const Stereo dry = ring[pos];
      intensity = approach(intensity, amount, quick);
      retain = approach(retain, vibrato, quick);
      protection = approach(protection, protect, quick);
      const double attackGain = guardAttack(input, ring[(cursor - 2) & MASK]);
      shape = approach(shape, formant, quick);
      response = approach(response, slew, quick);
      // Bound only the detector. A corrupt huge finite sample must not
      // destroy later correlation sums through catastrophic cancellation.
      if (tracker.push(flush(clamp(input.l, -32, 32)), flush(clamp(input.r, -32, 32))))
        measure(pos, mask ? mask : (noteMask ? noteMask : 4095), low, high);
      if (abs(dry.l) + abs(dry.r) < 1e-14) {
        if (quiet < delay)
          ++quiet;
      } else
        quiet = 0;
      if (voice) {
        period += quick * (targetPeriod - period);
        biasCorrection = approach(biasCorrection, note - center, response);
        pitchCorrection = approach(pitchCorrection, (retain - 1) * deviation, quick);
      }
      if (bypass) {
        mix = release ? releaseMix * smooth(double(--release) / releaseTime) : 0.0;
      } else {
        const double quality = reliability(pos);
        const double target = voice && !jump && quiet < peakLook / 6 ? quality * wet : 0;
        mix += clamp(target - mix, -fall, rise);
      }
      Stereo out = dry;
      if (mix > 0 || (!bypass && voice)) {
        double shift = bypass ? releaseCents : intensity * clamp(biasCorrection + pitchCorrection, -610, 610);
        if (abs(shift) < 0.025)
          shift = 0;
        cents = mix > 0 && attackGain > 0 ? shift : 0;
        const double mult = ratio(shift);
        // At zero formant retention the read head follows the pitch ratio.
        // At full retention each output pulse uses two pitch-synchronous
        // grains whose local read velocity is one at steady pitch.
        if (mix > 0 && attackGain > 0) {
          const double u = unit(phase + difference);
          const double q = shape * (1 - 1 / mult);
          const double extra = (1 - shape) * (mult - 1);
          const Stereo a = read(pos, difference - u * q, extra);
          const Stereo tuned =
              abs(q) < 1e-10 ? a : overlap(a, read(pos, difference + (1 - u) * q, extra), u, q);
          out = blend(dry, tuned, mix * attackGain);
        }
        // A brief consonant can hide this read head without resetting it.
        difference = centered(difference + (mult - 1) / period);
      } else {
        cents = 0;
        difference = 0;
      }
      if (voice) {
        // Drift-correct a common glottal landmark over complete periods.
        // Never jump the read phase in the middle of a rendered pulse.
        const Stereo old = ring[(pos - 1) & MASK];
        const double energy = abs(dry.l - 0.93 * old.l) + abs(dry.r - 0.93 * old.r);
        const double offset = centered(phase);
        const double weight = energy * (1 - 0.4 * abs(offset));
        if (weight > pulse) {
          pulse = weight;
          peakPhase = offset;
        }
        const double advance = (1 + pull) / period;
        if (phase < 0.5 && phase + advance >= 0.5) {
          pull = pulse > 1e-7 ? clamp(-0.35 * peakPhase, -0.04, 0.04) : 0;
          pulse = 0;
        }
        phase = unit(phase + advance);
      }
      left[i] = finite(out.l);
      right[i] = finite(out.r);
    }
  }
};
} // namespace mxv
