// Rhine Music Windows audio host. Only the local Node broker owns its stdio.
using System;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Linq;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using NAudio.CoreAudioApi;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

sealed class RhineWasapi : ISampleProvider, IDisposable
{
    public sealed class Command {
        public int id;
        public bool manual;
        public string action, path, trackId, deviceId, transitionMode, afterTrackId;
        public double? volume, position, replayGain;
    }
    // Media Foundation seeks while probing headers and reading audio. Keep a
    // small hot set of aligned pages, including the header. Only a cache miss
    // may replace the live HTTP response, never a speculative Seek() alone.
    sealed class OnlineStream : Stream {
        const int Page = 32768, ShortGap = 4, StallMs = 1600;
        sealed class Block {
            public long Index;
            public readonly byte[] Bytes = new byte[Page];
        }
        sealed class Download {
            public HttpWebRequest Request;
            public long Cursor, Target;
            public int Retries;
        }
        readonly object sync = new object();
        readonly Dictionary<long,LinkedListNode<Block>> pages = new Dictionary<long,LinkedListNode<Block>>();
        readonly LinkedList<Block> recent = new LinkedList<Block>();
        readonly string url;
        readonly long length;
        readonly int capacity, ahead;
        readonly bool analysis;
        volatile int reservePages = int.MaxValue;
        public void SetDuration(double seconds) {
            // Only relax the short read deadline when the contiguous lead
            // represents at least five seconds at this track's average rate.
            if (seconds > 0 && !double.IsInfinity(seconds))
                reservePages = (int)Math.Min(int.MaxValue, Math.Ceiling(5.0*length/seconds/Page));
        }
        readonly string validator;
        bool sequential, closed;
        long position;
        Download active;
        Exception failure;

        HttpWebRequest Request(long start, bool retry = false) {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Proxy = null; req.AllowAutoRedirect = false;
            req.Timeout = 7500;
            // A stalled body can be resumed while queued PCM is still audible.
            // A slow server gets the original timeout on the recovery request.
            req.ReadWriteTimeout = retry || analysis || sequential ? 7500 : StallMs;
            // The Windows HTTP/1.1 default only allows two concurrent requests.
            // The current clip, a gapless spare and cancellation can overlap.
            req.ServicePoint.ConnectionLimit = Math.Max(req.ServicePoint.ConnectionLimit, 6);
            if (start != 0) req.AddRange(start);
            return req;
        }
        public OnlineStream(string url) {
            this.url = url;
            analysis = url.Contains("&analysis=1");
            capacity = analysis ? 24 : 128;
            ahead = analysis ? 16 : 48;
            var request = Request(0);
            var response = (HttpWebResponse)request.GetResponse();
            try {
                length = response.ContentLength;
                if (response.StatusCode != HttpStatusCode.OK || length <= 0) throw new IOException("Invalid audio length");
                validator = response.Headers["ETag"] ?? response.Headers["Last-Modified"];
                sequential = response.Headers["Accept-Ranges"] == "none";
                Start(0,request,response);
            } catch { response.Close(); throw; }
        }
        void Start(long target, HttpWebRequest request = null, HttpWebResponse response = null) {
            var d = new Download { Target = target, Cursor = sequential ? 0 : target, Request = request };
            failure = null;
            active = d;
            System.Threading.ThreadPool.QueueUserWorkItem(_ => Pump(d,response));
        }
        bool ValidRange(HttpWebResponse response, long start) {
            long last;
            string header = response.Headers["Content-Range"] ?? "";
            string prefix = "bytes " + start + "-";
            int slash = header.IndexOf('/');
            return response.StatusCode == HttpStatusCode.PartialContent &&
                header.StartsWith(prefix,StringComparison.OrdinalIgnoreCase) && slash > prefix.Length &&
                header.Substring(slash+1) == length.ToString() &&
                long.TryParse(header.Substring(prefix.Length,slash-prefix.Length),out last) &&
                last >= start && last < length &&
                (last == length-1 || (last+1)%Page == 0) &&
                (response.ContentLength < 0 || response.ContentLength == last-start+1);
        }
        HttpWebResponse Open(Download d) {
            while (true) {
                long start = d.Cursor * Page;
                var req = Request(start, d.Retries > 0);
                lock(sync) {
                    if (d != active) return null;
                    d.Request = req;
                }
                HttpWebResponse result = null;
                try {
                    try { result = (HttpWebResponse)req.GetResponse(); }
                    catch(WebException ex) {
                        var error = ex.Response as HttpWebResponse;
                        if (error != null) error.Close();
                        if (start == 0 || error == null) throw;
                    }
                    if (result != null) {
                        var tag = result.Headers["ETag"] ?? result.Headers["Last-Modified"];
                        if (validator != null && validator != tag)
                            throw new IOException("Audio source changed");
                        if (result.StatusCode == HttpStatusCode.OK && result.ContentLength == length) {
                            lock(sync) {
                                if (d == active && start != 0) sequential = true;
                                d.Cursor = 0;
                            }
                            return result;
                        }
                        if (ValidRange(result,start)) return result;
                    }
                    if (start == 0) throw new IOException("Invalid audio response");
                } catch { if (result != null) result.Close(); throw; }
                if (result != null) result.Close();
                // A server may reject or misreport Range. Never treat bytes
                // from an unverified offset as the requested page.
                lock(sync) {
                    if (d != active) return null;
                    sequential = true; d.Cursor = 0;
                }
            }
        }
        void Pump(Download d, HttpWebResponse first) {
            try {
                var scratch = new byte[Page];
                while (true) {
                    using (var response = first ?? Open(d)) {
                        first = null;
                        if (response == null) return;
                        var body = response.GetResponseStream();
                        long end = response.StatusCode == HttpStatusCode.OK ? length :
                            1 + long.Parse(response.Headers["Content-Range"].Split('-')[1].Split('/')[0]);
                        int previousTimeout = 0;
                        while (d.Cursor * Page < end) {
                            int timeout;
                            lock(sync) {
                                while (active == d && d.Cursor > d.Target + ahead)
                                    System.Threading.Monitor.Wait(sync);
                                if (active != d) return;
                                timeout = analysis || sequential || d.Retries != 0 ? 7500 :
                                    d.Cursor - d.Target >= reservePages ? 3000 : StallMs;
                            }
                            if (timeout != previousTimeout && body.CanTimeout) {
                                body.ReadTimeout = timeout;
                                previousTimeout = timeout;
                            }
                            int size = (int)Math.Min(Page,length-d.Cursor*Page);
                            try {
                                for (int total=0;total<size;) {
                                    int n = body.Read(scratch,total,size-total);
                                    if (n == 0) throw new EndOfStreamException();
                                    total += n;
                                }
                            } catch (Exception ex) {
                                // Cursor advances only after a whole page. Discard any
                                // partial page and verify the resumed offset in Open.
                                lock (sync) {
                                    if (active != d) return;
                                    if (!(ex is IOException || ex is WebException) ||
                                        sequential || d.Retries >= 2) throw;
                                    d.Retries++;
                                }
                                try { d.Request.Abort(); } catch {}
                                break;
                            }
                            d.Retries = 0;
                            lock(sync) {
                                if (active != d) return;
                                // During a sequential fallback skip distant intermediate
                                // pages without evicting audio the listener just played.
                                if (d.Cursor < 2 || d.Cursor + capacity/2 >= d.Target)
                                    Store(d.Cursor,scratch,size);
                                d.Cursor++;
                                System.Threading.Monitor.PulseAll(sync);
                            }
                        }
                        if (d.Cursor * Page >= length) return;
                    }
                }
            } catch(Exception ex) {
                lock(sync) { if (active == d) failure = ex; }
            } finally {
                lock(sync) {
                    if (active == d) active = null;
                    System.Threading.Monitor.PulseAll(sync);
                }
            }
        }
        void Store(long index, byte[] data, int size) {
            if (pages.ContainsKey(index)) return;
            LinkedListNode<Block> node;
            if (pages.Count == capacity) {
                node = recent.First;
                while (node.Value.Index < 2) node = node.Next;
                recent.Remove(node); pages.Remove(node.Value.Index);
            } else node = new LinkedListNode<Block>(new Block());
            node.Value.Index = index;
            Buffer.BlockCopy(data,0,node.Value.Bytes,0,size);
            recent.AddLast(node); pages.Add(index,node);
        }
        void Cancel() {
            var old = active;
            active = null;
            System.Threading.Monitor.PulseAll(sync);
            if (old != null && old.Request != null)
                System.Threading.ThreadPool.QueueUserWorkItem(_ => { try { old.Request.Abort(); } catch {} });
        }
        public override int Read(byte[] buffer, int offset, int count) {
            lock(sync) {
                int read = 0;
                while (!closed && read < count && position < length) {
                    long index = position/Page;
                    LinkedListNode<Block> node;
                    if (!pages.TryGetValue(index,out node)) {
                        if (active != null && (index < active.Cursor ||
                            (!sequential && index > active.Cursor+ShortGap)))
                            Cancel();
                        if (active == null) {
                            if (failure != null) { var ex = failure; failure = null; throw new IOException("Audio download failed",ex); }
                            Start(index);
                        }
                        active.Target = index;
                        System.Threading.Monitor.PulseAll(sync);
                        System.Threading.Monitor.Wait(sync);
                        continue;
                    }
                    // Media Foundation can probe the end of an MP3 and then
                    // return to the cached header. Resume ahead of playback
                    // instead of waiting for the first cache miss to reconnect.
                    long last = (length-1)/Page;
                    if (active == null && failure == null && !sequential && index < 8 &&
                        index+ahead < last && pages.ContainsKey(last)) {
                        long gap = index+1;
                        while (gap <= index+ahead && pages.ContainsKey(gap)) gap++;
                        if (gap <= index+ahead) Start(gap);
                    }
                    recent.Remove(node); recent.AddLast(node);
                    int within = (int)(position%Page);
                    int size = (int)Math.Min(Math.Min(Page-within,count-read),length-position);
                    Buffer.BlockCopy(node.Value.Bytes,within,buffer,offset+read,size);
                    position += size; read += size;
                    if (active != null && index > active.Target && index < active.Cursor) {
                        active.Target = index;
                        System.Threading.Monitor.PulseAll(sync);
                    }
                }
                return read;
            }
        }
        public override long Seek(long offset, SeekOrigin origin) {
            lock(sync) {
                long target = checked(offset + (origin == SeekOrigin.Begin ? 0 : origin == SeekOrigin.End ? length : position));
                if (target < 0) throw new IOException();
                return position = target;
            }
        }
        public override long Position { get { lock(sync) return position; } set { Seek(value, SeekOrigin.Begin); } }
        public override long Length { get { return length; } }
        public override bool CanSeek { get { return true; } }
        public override bool CanRead { get { return true; } }
        public override bool CanWrite { get { return false; } }
        public override void Flush() { }
        public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
        public override void SetLength(long value) { throw new NotSupportedException(); }
        protected override void Dispose(bool disposing) {
            if (disposing) lock(sync) {
                closed = true; Cancel(); pages.Clear(); recent.Clear();
            }
            base.Dispose(disposing);
        }
    }
    sealed class Clip : IDisposable {
        public float Level = 1, Desired = 1;
        public int Ramp;
        public void Adjust(double? value, bool initial = false) {
            if (!value.HasValue) return;
            Desired = (float)Math.Max(0, Math.Min(4, value.Value));
            if (initial) Level = Desired;
            Ramp = initial ? 0 : Samples.WaveFormat.SampleRate * Samples.WaveFormat.Channels / 4;
        }
        readonly OnlineStream proxy;
        public readonly string Id;
        public readonly WaveStream Stream;
        public readonly ISampleProvider Samples;
        public Clip(string path, string id) {
            Id = id;
            try {
                if (path.StartsWith("http://127.0.0.1:")) {
                    proxy = new OnlineStream(path);
                    Stream = new StreamMediaFoundationReader(proxy, new MediaFoundationReader.MediaFoundationReaderSettings());
                } else Stream = Path.GetExtension(path).ToLowerInvariant() == ".wav"
                    ? (WaveStream)new WaveFileReader(path) : new MediaFoundationReader(path);
                Samples = Stream.ToSampleProvider();
                Duration = Stream.TotalTime.TotalSeconds;
                if (proxy != null) proxy.SetDuration(Duration);
            } catch { Dispose(); throw; }
        }
        // The decoder owns Stream on its worker thread. The output callback
        // only copies ready PCM, never waits on a file, network or decoder.
        readonly object fifo = new object();
        float[] ring;
        Thread producer;
        int readHead, filled, revision, rate, channels, batch;
        long consumed;
        bool disposed, eof;
        Exception fault;
        double origin;
        public double Duration { get; private set; }
        public double Position {
            get { lock(fifo) return Math.Min(Duration, origin + (double)consumed / rate / channels); }
        }
        public void Prime(double position) {
            lock(fifo) {
                origin = Math.Max(0, Math.Min(Duration, position));
                consumed = 0; readHead = filled = 0; eof = false;
                revision++;
                if (producer == null) {
                    rate = Samples.WaveFormat.SampleRate;
                    channels = Samples.WaveFormat.Channels;
                    // Let the decoder run ahead independently of the window.
                    // Keep the 2 MiB cap and the separate 200 ms startup gate.
                    ring = new float[Math.Min(rate*5, 524288/channels)*channels];
                    batch = Math.Min(rate/25,8192/channels)*channels;
                    producer = new Thread(Decode) { IsBackground=true, Name="Rhine audio decode" };
                    producer.Start();
                }
                Monitor.PulseAll(fifo);
                int minimum = Math.Min(ring.Length/2, rate/5*channels);
                var clock = System.Diagnostics.Stopwatch.StartNew();
                while (filled < minimum && !eof && fault == null && !disposed) {
                    int left = 8500 - (int)clock.ElapsedMilliseconds;
                    if (left <= 0) throw new IOException("Audio prebuffer timeout");
                    Monitor.Wait(fifo,left);
                }
                if (fault != null) throw new IOException("Audio decoder failed",fault);
            }
        }
        void Decode() {
            try {
                var block = new float[batch];
                int gen = 0;
                while (true) {
                    int request;
                    double start;
                    lock(fifo) {
                        while (!disposed && revision == gen && (eof || ring.Length-filled < batch))
                            Monitor.Wait(fifo);
                        if (disposed) return;
                        request = revision;
                        start = origin;
                    }
                    if (request != gen) {
                        if (gen != 0 || start > 0) Stream.CurrentTime = TimeSpan.FromSeconds(start);
                        gen = request;
                    }
                    int n = Samples.Read(block,0,block.Length);
                    lock(fifo) {
                        if (disposed) return;
                        if (gen != revision) continue;
                        if (n == 0) eof = true;
                        else {
                            int tail = (readHead+filled)%ring.Length;
                            int first = Math.Min(n,ring.Length-tail);
                            Array.Copy(block,0,ring,tail,first);
                            if (first < n) Array.Copy(block,first,ring,0,n-first);
                            filled += n;
                        }
                        Monitor.PulseAll(fifo);
                    }
                }
            } catch (Exception ex) {
                lock(fifo) { fault = ex; Monitor.PulseAll(fifo); }
            } finally { CloseStream(); }
        }
        // -1 is a temporary underrun. Only 0 denotes the real track boundary.
        public int ReadReady(float[] dst,int offset,int count) {
            lock(fifo) {
                if (filled == 0) {
                    if (fault != null) throw new IOException("Audio decode failed",fault);
                    return eof ? 0 : -1;
                }
                int n = Math.Min(count,filled);
                int first = Math.Min(n,ring.Length-readHead);
                // NAudio may expose its byte-backed WaveBuffer as float[].
                Buffer.BlockCopy(ring,readHead*4,dst,offset*4,first*4);
                if (first < n) Buffer.BlockCopy(ring,0,dst,(offset+first)*4,(n-first)*4);
                readHead = (readHead+n)%ring.Length;
                filled -= n; consumed += n;
                Monitor.PulseAll(fifo);
                return n;
            }
        }
        void CloseStream() {
            try { if (Stream != null) Stream.Dispose(); }
            catch { /* an interrupted Media Foundation reader can already be closed */ }
            finally { if (proxy != null) proxy.Dispose(); }
        }
        public void Dispose() {
            lock(fifo) {
                if (disposed) return;
                disposed = true;
                Monitor.PulseAll(fifo);
            }
            if (producer == null) CloseStream();
            else if (proxy != null) proxy.Dispose();
        }
    }
    readonly object gate = new object();
    // The playback host is separate from the WebView and the analysis
    // processes. Keep decoding and stream reads eligible for full speed as
    // long as a clip is active. Leave thread priorities and system timers alone.
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct PowerThrottlingState { public uint Version, ControlMask, StateMask; }
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern bool SetProcessInformation(IntPtr process, int type, ref PowerThrottlingState state, int size);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    bool playbackProtected, policyUnavailable;
    void ProtectPlayback(bool active) {
        if (playbackProtected == active || policyUnavailable) return;
        const int ProcessPowerThrottling = 4;
        const uint ExecutionSpeed = 1;
        var policy = new PowerThrottlingState { Version = 1, ControlMask = active ? ExecutionSpeed : 0u };
        try {
            if (SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, ref policy,
                System.Runtime.InteropServices.Marshal.SizeOf(policy))) playbackProtected = active;
            else policyUnavailable = true;
        } catch (EntryPointNotFoundException) { policyUnavailable = true; }
    }
    readonly MMDeviceEnumerator enumerator = new MMDeviceEnumerator();
    WasapiOut output;
    MMDevice endpoint;
    Clip current, next, retired;
    string device = "default", mode = "fade-out", problem;
    int ended, boundary, fade, fadeLength, underruns;
    int lastReadTick, lateCallbacks, expectedBufferMs;
    float gain = 1, target = 1, volume = 0;
    volatile bool playing, finished;
    // Join the Windows multimedia scheduler on the actual output thread,
    // not on the shell, the command thread or the loudness/decoder threads.
    [System.Runtime.InteropServices.DllImport("avrt.dll",CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
    static extern IntPtr AvSetMmThreadCharacteristics(string taskName,ref uint taskIndex);
    [System.Runtime.InteropServices.DllImport("avrt.dll")]
    static extern bool AvRevertMmThreadCharacteristics(IntPtr handle);
    [ThreadStatic] static bool audioRegistered;
    [ThreadStatic] static IntPtr audioTask;
    static void RegisterAudioThread() {
        if (audioRegistered) return;
        audioRegistered = true;
        uint taskIndex = 0;
        try { audioTask = AvSetMmThreadCharacteristics("Audio",ref taskIndex); }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
    }
    static void ReleaseAudioThread() {
        if (audioTask != IntPtr.Zero) AvRevertMmThreadCharacteristics(audioTask);
        audioTask = IntPtr.Zero;
        audioRegistered = false;
    }
    public WaveFormat WaveFormat { get { return current.Samples.WaveFormat; } }
    public int Read(float[] buffer, int offset, int count) {
        RegisterAudioThread();
        lock (gate) {
            // A long gap in the output thread and an empty decoder FIFO are
            // different faults. Count both without logging from this callback.
            int tick = Environment.TickCount;
            if (lastReadTick != 0 && unchecked(tick - lastReadTick) > expectedBufferMs) lateCallbacks++;
            lastReadTick = tick;
            int written = 0;
            while (written < count) {
                int n = current.ReadReady(buffer, offset + written, count - written);
                if (n < 0) {
                    underruns++;
                    for (int i = written; i < count; i++) buffer[offset+i] = 0;
                    return count;
                }
                if (n == 0) {
                    if (output == null || next == null) break;
                    retired = current; current = next; next = null; boundary++;
                    continue;
                }
                for (int i = 0; i < n; i++) {
                    if (fade > 0) { gain += (target - gain) / fade; fade--; }
                    if (current.Ramp > 0) current.Level += (current.Desired-current.Level)/current.Ramp--;
                    buffer[offset + written + i] *= volume * gain * current.Level;
                }
                written += n;
            }
            return written;
        }
    }
    // Never open/close an endpoint inside a Windows notification callback.
    // Coalesce duplicate role notifications and re-check on the control side.
    sealed class EndpointWatch : NAudio.CoreAudioApi.Interfaces.IMMNotificationClient {
        public int Changed;
        public void OnDefaultDeviceChanged(DataFlow flow, Role role, string id) {
            if (flow == DataFlow.Render && role != Role.Communications)
                Interlocked.Exchange(ref Changed,1);
        }
        public void OnDeviceStateChanged(string id, DeviceState state) { Interlocked.Exchange(ref Changed,1); }
        public void OnDeviceAdded(string id) { }
        public void OnDeviceRemoved(string id) { Interlocked.Exchange(ref Changed,1); }
        public void OnPropertyValueChanged(string id, PropertyKey key) { }
    }
    readonly EndpointWatch watch = new EndpointWatch();
    readonly object control = new object();
    readonly Timer routeTimer;
    string endpointId;
    bool closed;
    int checkTicks, faultTicks, switches;
    volatile bool routeFault;
    bool Following { get { return device == "default" || device == "exclusive:default"; } }
    RhineWasapi() {
        routeTimer = new Timer(CheckRoute,null,Timeout.Infinite,Timeout.Infinite);
        try { enumerator.RegisterEndpointNotificationCallback(watch); }
        catch { /* Periodic verification also covers drivers missing notifications. */ }
    }
    void CheckRoute(object ignored) {
        if (!Monitor.TryEnter(control)) return;
        try {
            if (closed || !Following || current == null || finished || output == null) return;
            if (!routeFault && Interlocked.Exchange(ref watch.Changed,0) == 0 && ++checkTicks < 15) return;
            checkTicks = 0;
            string id;
            try {
                using (var candidate = Resolve(device)) id = candidate.ID;
            } catch {
                if (routeFault && ++faultTicks >= 6) FailRoute();
                return;
            }
            if (id == endpointId) {
                // On unplug the old endpoint can remain the default briefly.
                if (routeFault && ++faultTicks >= 6) FailRoute();
                return;
            }
            if (!finished) {
                SwitchOutput();
                switches++;
            }
        } catch {
            FailRoute();
        } finally { Monitor.Exit(control); }
    }
    void FailRoute() {
        routeFault = false;
        problem = "音频输出设备不可用，请检查系统默认输出";
        playing = false; finished = true;
    }
    void SwitchOutput() {
        // Keep the current decoder, PCM cursor, gain and gapless successor.
        CloseOutput();
        if (current != null && !finished && (playing || !device.StartsWith("exclusive:"))) OpenOutput();
    }
    MMDevice Resolve(string key) {
        string id = key.StartsWith("exclusive:") ? key.Substring(10) : key;
        if (id == "default") {
            try { return enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Console); }
            catch { return enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia); }
        }
        return enumerator.GetDevice(Encoding.UTF8.GetString(Convert.FromBase64String(id)));
    }
    object Devices() {
        var items = new List<object>();
        foreach (var d in enumerator.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active)) {
            using (d) items.Add(new { id = Convert.ToBase64String(Encoding.UTF8.GetBytes(d.ID)), name = d.FriendlyName });
        }
        return new { devices = items };
    }
    void CloseOutput() {
        routeTimer.Change(Timeout.Infinite,Timeout.Infinite);
        WasapiOut old;
        lock(gate) {
            old = output;
            output = null; routeFault = false; faultTicks = 0;
        }
        if (old != null) {
            try { old.Stop(); } catch { /* unplugged */ }
            try { old.Dispose(); } catch { /* disconnected driver */ }
        }
        if (endpoint != null) { endpoint.Dispose(); endpoint = null; }
        endpointId = null;
    }
    void OpenOutput() {
        bool exclusive = device.StartsWith("exclusive:");
        endpoint = Resolve(device);
        endpointId = endpoint.ID;
        var share = exclusive ? AudioClientShareMode.Exclusive : AudioClientShareMode.Shared;
        IWaveProvider provider = new SampleToWaveProvider(this);
        if (exclusive) {
            using (var client = endpoint.AudioClient) {
                if (!client.IsFormatSupported(share, provider.WaveFormat)) {
                    provider = new SampleToWaveProvider16(this);
                    if (!client.IsFormatSupported(share, provider.WaveFormat))
                        throw new InvalidOperationException("设备不支持此采样率的独占输出，请选择共享模式");
                }
            }
        }
        // Event-driven shared output is independent of the background timer
        // resolution. Keep the previous exclusive mode for driver compatibility.
        lastReadTick = 0;
        expectedBufferMs = exclusive ? 100 : 140;
        var sink = new WasapiOut(endpoint,share,!exclusive,expectedBufferMs);
        try { sink.Init(provider); }
        catch {
            sink.Dispose();
            if (exclusive) throw;
            endpoint.Dispose();
            endpoint = Resolve(device);
            endpointId = endpoint.ID;
            expectedBufferMs = 200;
            sink = new WasapiOut(endpoint,share,false,expectedBufferMs);
            try { sink.Init(provider); }
            catch { sink.Dispose(); throw; }
        }
        output = sink;
        sink.PlaybackStopped += (sender, args) => {
            ReleaseAudioThread();
            lock (gate) {
                if (output != sink) return;
                if (args.Exception != null && Following && playing) {
                    // Allow Windows to finish routing before falling back.
                    routeFault = true;
                    return;
                }
                playing = false; finished = true;
                if (args.Exception == null) ended++;
                else problem = "音频设备已断开或读取失败";
            }
        };
        if (Following) routeTimer.Change(200,200);
        if (playing) sink.Play();
    }
    void ClearNext() {
        if (next != null) next.Dispose();
        if (retired != null) retired.Dispose();
        next = retired = null;
    }
    void Stop() {
        CloseOutput();
        lock (gate) {
            ClearNext();
            if (current != null) current.Dispose();
            current = null; playing = false; finished = false; problem = null;
        }
    }
    void Reopen(double position) {
        CloseOutput();
        current.Prime(position);
        finished = false;
        if (playing || !device.StartsWith("exclusive:")) OpenOutput();
    }
    object State() {
        ProtectPlayback(playing);
        lock (gate) {
            return new {
                trackId = current == null ? "" : current.Id,
                nextTrackId = next == null ? null : next.Id, deviceId = device,
                playing, transitionMode = mode, endedSerial = ended, boundarySerial = boundary,
                underruns, switches, lateCallbacks, playbackProtected, duration = current == null ? 0 : current.Duration,
                currentTime = current == null ? 0 : current.Position,
                outputSampleRate = current == null ? 0 : WaveFormat.SampleRate,
                finished, replayGain = current == null ? 1 : current.Desired, error = problem
            };
        }
    }
    public object Execute(Command cmd) {
        lock(control) {
            if (cmd.action == "play") ProtectPlayback(true);
            try { return ExecuteLocked(cmd); }
            catch { ProtectPlayback(playing); throw; }
        }
    }
    object ExecuteLocked(Command cmd) {
        if (cmd.action == "devices") return Devices();
        if (finished && output != null) CloseOutput();
        if (cmd.volume.HasValue) lock (gate) volume = (float)cmd.volume.Value;
        if (cmd.transitionMode != null) mode = cmd.transitionMode;
        switch (cmd.action) {
            case "replayGain":
                lock (gate) {
                    if (current != null && current.Id == cmd.trackId) current.Adjust(cmd.replayGain);
                    if (next != null && next.Id == cmd.trackId) next.Adjust(cmd.replayGain);
                }
                break;
            case "stop": Stop(); break;
            case "device":
                using (var check = Resolve(cmd.deviceId)) {
                    if (check.State != DeviceState.Active) throw new InvalidOperationException("输出设备不可用");
                }
                device = cmd.deviceId;
                if (current != null && !finished) SwitchOutput();
                break;
            case "play":
                if (cmd.path != null) {
                    Stop();
                    device = cmd.deviceId ?? device;
                    current = new Clip(cmd.path, cmd.trackId);
                    current.Adjust(cmd.replayGain,true);
                    underruns = lateCallbacks = 0;
                    current.Prime(cmd.position ?? 0);
                    fadeLength = WaveFormat.SampleRate * WaveFormat.Channels * 45 / 100;
                    fade = mode == "fade-in-out" ? (cmd.manual ? fadeLength * 14 / 45 : fadeLength) : 0;
                    gain = fade > 0 ? 0 : 1; target = 1;
                    playing = true; OpenOutput();
                } else if (current != null && !finished) {
                    lock(gate) lastReadTick = 0;
                    playing = true;
                    if (output == null) OpenOutput();
                    else if (Following) {
                        string id;
                        using (var desired = Resolve(device)) id = desired.ID;
                        if (endpointId != id || routeFault) SwitchOutput();
                        else output.Play();
                    } else output.Play();
                }
                break;
            case "pause":
                if (device.StartsWith("exclusive:")) CloseOutput();
                else if (output != null) output.Pause();
                playing = false; break;
            case "seek":
                if (current != null) Reopen(cmd.position ?? 0);
                break;
            case "fadeOut":
                lock (gate) { target = 0; fade = cmd.manual ? fadeLength * 14 / 45 : fadeLength; }
                break;
            case "prepareNext":
                var clip = new Clip(cmd.path, cmd.trackId);
                clip.Adjust(cmd.replayGain,true);
                try { clip.Prime(0); } catch { clip.Dispose(); throw; }
                lock (gate) {
                    if (!playing || current == null || current.Id != cmd.afterTrackId || !WaveFormat.Equals(clip.Samples.WaveFormat)) {
                        clip.Dispose(); throw new InvalidOperationException("音频格式不同，将正常切换");
                    }
                    ClearNext(); next = clip;
                }
                break;
            case "cancelNext": lock (gate) ClearNext(); break;
        }
        return State();
    }
    public void Dispose() {
        lock(control) {
            closed = true;
            Stop(); routeTimer.Dispose();
            try { enumerator.UnregisterEndpointNotificationCallback(watch); } catch { }
            enumerator.Dispose();
        }
    }
    // K-weighted gated loudness for mono/stereo music. Analysis runs in
    // a separate process and never creates an output endpoint.
    sealed class Filter {
        readonly double b0,b1,b2,a1,a2;
        double z1,z2;
        public Filter(int rate, bool shelf) {
            double k = Math.Tan(Math.PI * (shelf ? 1681.974450955533 : 38.13547087602444) / rate);
            double q = shelf ? .7071752369554196 : .5003270373238773;
            double d = 1 + k/q + k*k;
            a1 = 2*(k*k-1)/d; a2 = (1-k/q+k*k)/d;
            double h = Math.Pow(10,3.999843853973347/20), m = Math.Pow(h,.4996667741545416);
            b0 = shelf ? (h+m*k/q+k*k)/d : 1;
            b1 = shelf ? 2*(k*k-h)/d : -2;
            b2 = shelf ? (h-m*k/q+k*k)/d : 1;
        }
        public double Apply(double x) {
            double y = x*b0 + z1;
            z1 = x*b1 + z2 - a1*y;
            z2 = x*b2 - a2*y;
            return y;
        }
    }
    static object Measure(Clip clip) {
        var format = clip.Samples.WaveFormat;
        int channels = format.Channels, rate = format.SampleRate;
        if (channels < 1 || channels > 2 || rate < 8000) throw new NotSupportedException();
        var shelf = Enumerable.Range(0,channels).Select(i=>new Filter(rate,true)).ToArray();
        var high = Enumerable.Range(0,channels).Select(i=>new Filter(rate,false)).ToArray();
        var samples = new float[8192 * channels];
        var window = new double[4];
        var blocks = new Dictionary<string,int>();
        int n, frames=0, step=0;
        double peak=0, sum=0;
        while ((n=clip.Samples.Read(samples,0,samples.Length))>0) {
            for (int i=0;i<n;i+=channels) {
                for (int c=0;c<channels;c++) {
                    double x=samples[i+c];
                    peak=Math.Max(peak,Math.Abs(x));
                    double y=high[c].Apply(shelf[c].Apply(x));
                    sum+=y*y;
                }
                if (++frames<rate/10) continue;
                window[step++%4]=sum/frames;
                frames=0; sum=0;
                if (step<4) continue;
                double lu=-.691+10*Math.Log10(window.Sum()/4);
                if (lu < -70 || Double.IsNaN(lu) || Double.IsInfinity(lu)) continue;
                string bin=((int)Math.Round(lu*10)).ToString();
                int count; blocks.TryGetValue(bin,out count); blocks[bin]=count+1;
            }
        }
        return new { peak, blocks };
    }
    [MTAThread]
    static void Main(string[] args) {
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        var json = new JavaScriptSerializer();
        if (args.Length == 1 && args[0] == "--measure-loop") {
            System.Diagnostics.Process.GetCurrentProcess().PriorityClass = System.Diagnostics.ProcessPriorityClass.BelowNormal;
            string source;
            while ((source = Console.ReadLine()) != null) {
                try {
                    using (var clip = new Clip(json.Deserialize<string>(source), "analysis"))
                        Console.WriteLine(json.Serialize(Measure(clip)));
                } catch { Console.WriteLine("null"); }
            }
            return;
        }
        if (args.Length == 1 && args[0] == "--measure") {
            try {
                System.Diagnostics.Process.GetCurrentProcess().PriorityClass = System.Diagnostics.ProcessPriorityClass.BelowNormal;
                using (var clip = new Clip(json.Deserialize<string>(Console.ReadLine()), "analysis"))
                    Console.WriteLine(json.Serialize(Measure(clip)));
            } catch (Exception ex) { Console.Error.WriteLine(ex.GetType().Name + " " + ex.HResult); Environment.ExitCode = 1; }
            return;
        }
        using (var host = new RhineWasapi()) {
            string line;
            while ((line = Console.ReadLine()) != null) {
                Command cmd = null;
                try {
                    cmd = json.Deserialize<Command>(line);
                    Console.WriteLine(json.Serialize(new { id = cmd.id, result = host.Execute(cmd) }));
                } catch (Exception ex) {
                    if (cmd != null && (cmd.action == "play" || cmd.action == "device" || cmd.action == "seek")) {
                        try { lock(host.control) { host.Stop(); host.ProtectPlayback(false); } } catch { }
                    }
                    var text = ex is InvalidOperationException ? ex.Message :
                        "Windows 音频操作失败，请检查设备、文件格式或独占权限 (" + ex.HResult.ToString("X8") + ")";
                    Console.WriteLine(json.Serialize(new { id = cmd == null ? 0 : cmd.id, error = text }));
                }
            }
        }
    }
}
