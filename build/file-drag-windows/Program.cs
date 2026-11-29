using System.Buffers.Binary;
using System.Net;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;
using ComDataObject = System.Runtime.InteropServices.ComTypes.IDataObject;

namespace EzShell.FileDrag;

internal sealed record OfferedFile(string Name, long Size, long Modified, string Url, bool Directory = false);

// ComTypes.IStream hides HRESULT, so it cannot return S_FALSE at EOF.
[ComVisible(true), Guid("0000000C-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface NativeStream
{
    [PreserveSig] int Read([Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 1)] byte[] buffer, int count, IntPtr read);
    void Write([In, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 1)] byte[] buffer, int count, IntPtr written);
    void Seek(long offset, int origin, IntPtr result);
    void SetSize(long size);
    void CopyTo(IStream target, long count, IntPtr read, IntPtr written);
    void Commit(int flags);
    void Revert();
    void LockRegion(long offset, long count, int type);
    void UnlockRegion(long offset, long count, int type);
    void Stat(out STATSTG info, int flags);
    void Clone(out NativeStream copy);
}

internal static class Native
{
    [DllImport("ole32.dll")] internal static extern int OleInitialize(IntPtr reserved);
    [DllImport("ole32.dll")] internal static extern void OleUninitialize();
    [DllImport("ole32.dll")] internal static extern int DoDragDrop(ComDataObject data, IDropSource source, uint allowed, out uint effect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
    [StructLayout(LayoutKind.Sequential)] internal struct Point { internal int X, Y; }
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] internal static extern bool GetPhysicalCursorPos(out Point point);
    [DllImport("user32.dll")] internal static extern IntPtr WindowFromPhysicalPoint(Point point);
    [DllImport("user32.dll")] internal static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("kernel32.dll")] internal static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool AttachThreadInput(uint thread, uint other, [MarshalAs(UnmanagedType.Bool)] bool attach);
    [DllImport("kernel32.dll")] internal static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
    [DllImport("kernel32.dll")] internal static extern IntPtr GlobalLock(IntPtr memory);
    [DllImport("kernel32.dll")] internal static extern bool GlobalUnlock(IntPtr memory);
    [DllImport("kernel32.dll")] internal static extern IntPtr GlobalFree(IntPtr memory);
    [DllImport("shell32.dll")] internal static extern int SHCreateStdEnumFmtEtc(uint count, [In] FORMATETC[] formats, out IEnumFORMATETC enumerator);

    internal static STGMEDIUM Memory(byte[] bytes)
    {
        IntPtr handle = GlobalAlloc(0x42, (UIntPtr)bytes.Length);
        if (handle == IntPtr.Zero) throw new OutOfMemoryException();
        IntPtr pointer = GlobalLock(handle);
        if (pointer == IntPtr.Zero) { GlobalFree(handle); throw new OutOfMemoryException(); }
        Marshal.Copy(bytes, 0, pointer, bytes.Length);
        GlobalUnlock(handle);
        return new STGMEDIUM { tymed = TYMED.TYMED_HGLOBAL, unionmember = handle };
    }
}

[ComVisible(true), Guid("00000121-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IDropSource
{
    [PreserveSig] int QueryContinueDrag([MarshalAs(UnmanagedType.Bool)] bool escape, uint keys);
    [PreserveSig] int GiveFeedback(uint effect);
}

[ComVisible(true), Guid("3D8B0590-F691-11D2-8EA9-006097DF5BD4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IDataObjectAsyncCapability
{
    [PreserveSig] int SetAsyncMode([MarshalAs(UnmanagedType.Bool)] bool enabled);
    [PreserveSig] int GetAsyncMode([MarshalAs(UnmanagedType.Bool)] out bool enabled);
    [PreserveSig] int StartOperation(IntPtr context);
    [PreserveSig] int InOperation([MarshalAs(UnmanagedType.Bool)] out bool active);
    [PreserveSig] int EndOperation(int result, IntPtr context, uint effects);
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class DropSource : IDropSource
{
    private readonly IntPtr originWindow;
    private bool leftOrigin;
    internal volatile bool Dropped;
    internal DropSource(IntPtr originWindow = default) { this.originWindow = originWindow; }
    public int QueryContinueDrag(bool escape, uint keys)
    {
        if (escape || (Native.GetAsyncKeyState(27) & 0x8000) != 0) return 0x40101; // DRAGDROP_S_CANCEL
        bool held = (Native.GetAsyncKeyState(1) & 0x8000) != 0;
        if (originWindow != IntPtr.Zero)
        {
            if (!Native.GetPhysicalCursorPos(out var point)) return 0x40101;
            bool inside = Native.GetAncestor(Native.WindowFromPhysicalPoint(point), 2) == originWindow;
            if (!inside) leftOrigin = true;
            // Returning a promised file to Chromium can materialize it as a
            // local "download" and then upload it back. Cancel that gesture.
            // Allow the initial border crossing before arming this check.
            if (inside && (leftOrigin || !held)) return 0x40101;
        }
        // OLE's queued key state can reset during a cross-process handoff.
        // Only a physical mouse release may authorize reading file contents.
        if (held) return 0;
        Dropped = true;
        return 0x40100; // DRAGDROP_S_DROP
    }
    public int GiveFeedback(uint effect) => 0x40102;
}

/// <summary>Reads remote bytes only when the accepted drop target reads this stream.</summary>
[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class RemoteStream : NativeStream, IDisposable
{
    private static readonly HttpClient Http = new(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
        { Timeout = Timeout.InfiniteTimeSpan };
    private readonly OfferedFile file;
    private readonly DropSource source;
    private readonly CancellationTokenSource cancelled = new();
    private Stream? stream;
    private HttpResponseMessage? response;
    private long position;
    private bool disposed;

    internal RemoteStream(OfferedFile file, DropSource source) { this.file = file; this.source = source; }

    public int Read(byte[] buffer, int count, IntPtr read)
    {
        if (disposed) throw new ObjectDisposedException(nameof(RemoteStream));
        if (!source.Dropped) throw new COMException("A drop has not been accepted.", unchecked((int)0x8000000A));
        if (count < 0 || count > buffer.Length) throw new ArgumentOutOfRangeException(nameof(count));
        int length = (int)Math.Min(count, Math.Max(0, file.Size - position));
        int received = 0;
        if (length > 0)
        {
            if (stream == null)
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, file.Url);
                if (position > 0) request.Headers.Range = new(position, null);
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancelled.Token);
                deadline.CancelAfter(TimeSpan.FromSeconds(30));
                response = Http.Send(request, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
                response.EnsureSuccessStatusCode();
                if (response.Content.Headers.ContentLength != file.Size - position) throw new IOException("Remote file size changed.");
                stream = response.Content.ReadAsStream(cancelled.Token);
            }
            using var idle = CancellationTokenSource.CreateLinkedTokenSource(cancelled.Token);
            idle.CancelAfter(TimeSpan.FromSeconds(60));
            while (received < length)
            {
                int next = stream.ReadAsync(buffer.AsMemory(received, length - received), idle.Token).AsTask().GetAwaiter().GetResult();
                if (next == 0) throw new IOException("Remote file ended unexpectedly.");
                received += next;
                idle.CancelAfter(TimeSpan.FromSeconds(60));
            }
            position += received;
        }
        if (read != IntPtr.Zero) Marshal.WriteInt32(read, received);
        return received == count ? 0 : 1;
    }

    public void Seek(long offset, int origin, IntPtr result)
    {
        long next = checked((origin switch { 0 => 0, 1 => position, 2 => file.Size, _ => throw new ArgumentException("Invalid seek origin.") }) + offset);
        if (next < 0) throw new IOException("Invalid file offset.");
        if (next != position) { stream?.Dispose(); response?.Dispose(); stream = null; response = null; position = next; }
        if (result != IntPtr.Zero) Marshal.WriteInt64(result, position);
    }
    public void Stat(out STATSTG info, int flags) => info = new STATSTG { type = 2, cbSize = file.Size, pwcsName = (flags & 1) == 0 ? file.Name : null! };
    public void Clone(out NativeStream copy) { var clone = new RemoteStream(file, source); clone.position = position; copy = clone; }
    public void CopyTo(IStream target, long count, IntPtr read, IntPtr written)
    {
        long total = 0;
        // cb is unsigned in COM; Shell uses UINT64_MAX to mean "to EOF".
        count = (long)Math.Min(unchecked((ulong)count), (ulong)Math.Max(0, file.Size - position));
        byte[] buffer = new byte[65536];
        IntPtr amount = Marshal.AllocCoTaskMem(4);
        IntPtr output = Marshal.AllocCoTaskMem(4);
        try
        {
            while (total < count && position < file.Size)
            {
                Read(buffer, (int)Math.Min(buffer.Length, count - total), amount);
                int length = Marshal.ReadInt32(amount);
                target.Write(buffer, length, output);
                if (Marshal.ReadInt32(output) != length) throw new IOException("The destination did not accept all bytes.");
                total += length;
            }
            if (read != IntPtr.Zero) Marshal.WriteInt64(read, total);
            if (written != IntPtr.Zero) Marshal.WriteInt64(written, total);
        }
        finally { Marshal.FreeCoTaskMem(amount); Marshal.FreeCoTaskMem(output); }
    }
    public void Write(byte[] buffer, int count, IntPtr written) => throw new UnauthorizedAccessException();
    public void SetSize(long size) => throw new UnauthorizedAccessException();
    public void Commit(int flags) {}
    public void Revert() => throw new NotSupportedException();
    public void LockRegion(long offset, long count, int type) => throw new NotSupportedException();
    public void UnlockRegion(long offset, long count, int type) => throw new NotSupportedException();
    public void Dispose()
    {
        if (disposed) return;
        disposed = true; cancelled.Cancel(); stream?.Dispose(); response?.Dispose(); cancelled.Dispose();
        GC.SuppressFinalize(this);
    }
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class RemoteFiles : ComDataObject, IDataObjectAsyncCapability, IDisposable
{
    private static readonly short Descriptor = unchecked((short)Native.RegisterClipboardFormat("FileGroupDescriptorW"));
    private static readonly short Contents = unchecked((short)Native.RegisterClipboardFormat("FileContents"));
    private static readonly short Effect = unchecked((short)Native.RegisterClipboardFormat("Preferred DropEffect"));
    private readonly OfferedFile[] files;
    private readonly DropSource source;
    private readonly List<RemoteStream> streams = new();
    private bool asynchronous = true;
    internal volatile bool Active;
    internal volatile bool Failed;
    internal int FailureCode;
    internal RemoteFiles(OfferedFile[] files, DropSource source) { this.files = files; this.source = source; }
    private static FORMATETC Format(short id, TYMED type, int index = -1) => new() {
        cfFormat = id, dwAspect = DVASPECT.DVASPECT_CONTENT, tymed = type, lindex = index
    };
    public void GetData(ref FORMATETC format, out STGMEDIUM medium)
    {
        int error = QueryGetData(ref format);
        if (error != 0) throw new COMException("Unsupported format.", error);
        if (format.cfFormat == Descriptor)
        {
            var bytes = new byte[4 + 592 * files.Length];
            BinaryPrimitives.WriteInt32LittleEndian(bytes, files.Length);
            for (int i = 0; i < files.Length; i++)
            {
                var block = bytes.AsSpan(4 + 592 * i, 592);
                BinaryPrimitives.WriteUInt32LittleEndian(block, files[i].Directory ? 0x80004024 : 0x80004064);
                BinaryPrimitives.WriteUInt32LittleEndian(block[36..], files[i].Directory ? 0x10u : 0x80u);
                BinaryPrimitives.WriteInt64LittleEndian(block[56..], DateTimeOffset.FromUnixTimeSeconds(files[i].Modified).ToFileTime());
                BinaryPrimitives.WriteUInt32LittleEndian(block[64..], (uint)(files[i].Size >> 32));
                BinaryPrimitives.WriteUInt32LittleEndian(block[68..], (uint)files[i].Size);
                Encoding.Unicode.GetBytes(files[i].Name.Replace('/', '\\')).CopyTo(block[72..]);
            }
            medium = Native.Memory(bytes);
        }
        else if (format.cfFormat == Effect) medium = Native.Memory(BitConverter.GetBytes(1));
        else
        {
            if (format.lindex < 0) throw new COMException("Specify a file index.", unchecked((int)0x80040068));
            // Explorer can request and inspect IStream before the mouse is
            // released. Returning E_PENDING here makes some targets reject
            // the entire drag. Creating a lazy stream is safe: Read itself
            // gates all remote I/O until QueryContinueDrag accepts the drop.
            var stream = new RemoteStream(files[format.lindex], source);
            lock (streams) streams.Add(stream);
            medium = new STGMEDIUM { tymed = TYMED.TYMED_ISTREAM,
                unionmember = Marshal.GetComInterfaceForObject(stream, typeof(NativeStream)) };
        }
    }
    public int QueryGetData(ref FORMATETC format)
    {
        if (format.dwAspect != DVASPECT.DVASPECT_CONTENT) return unchecked((int)0x8004006B);
        if ((format.cfFormat == Descriptor || format.cfFormat == Effect) && (format.tymed & TYMED.TYMED_HGLOBAL) != 0) return 0;
        if (format.cfFormat == Contents && (format.tymed & TYMED.TYMED_ISTREAM) != 0 &&
            format.lindex >= -1 && format.lindex < files.Length &&
            (format.lindex < 0 || !files[format.lindex].Directory)) return 0;
        return unchecked((int)0x80040064);
    }
    public IEnumFORMATETC EnumFormatEtc(DATADIR direction)
    {
        if (direction != DATADIR.DATADIR_GET) throw new NotSupportedException();
        var formats = new[] { Format(Descriptor, TYMED.TYMED_HGLOBAL), Format(Contents, TYMED.TYMED_ISTREAM, 0), Format(Effect, TYMED.TYMED_HGLOBAL) };
        Marshal.ThrowExceptionForHR(Native.SHCreateStdEnumFmtEtc((uint)formats.Length, formats, out var enumerator));
        return enumerator;
    }
    public void GetDataHere(ref FORMATETC format, ref STGMEDIUM medium) => throw new NotSupportedException();
    public int GetCanonicalFormatEtc(ref FORMATETC input, out FORMATETC output) { output = input; output.ptd = IntPtr.Zero; return 0x40130; }
    public void SetData(ref FORMATETC format, ref STGMEDIUM medium, bool release)
    {
        // Shell may report its preferred/performed effect. It owns a released medium.
        if (release) ReleaseStgMedium(ref medium);
    }
    [DllImport("ole32.dll")] private static extern void ReleaseStgMedium(ref STGMEDIUM medium);
    public int DAdvise(ref FORMATETC format, ADVF flags, IAdviseSink sink, out int connection) { connection = 0; return unchecked((int)0x80040003); }
    public void DUnadvise(int connection) => throw new NotSupportedException();
    public int EnumDAdvise(out IEnumSTATDATA enumerator) { enumerator = null!; return unchecked((int)0x80040003); }
    public int SetAsyncMode(bool enabled) { asynchronous = enabled; return 0; }
    public int GetAsyncMode(out bool enabled) { enabled = asynchronous; return 0; }
    public int StartOperation(IntPtr context) { Active = true; return 0; }
    public int InOperation(out bool active) { active = Active; return 0; }
    public int EndOperation(int result, IntPtr context, uint effect) { FailureCode = result; Failed = result < 0; Active = false; Dispose(); return 0; }
    public void Dispose() { lock (streams) { foreach (var stream in streams) stream.Dispose(); streams.Clear(); } }
}

internal static class Program
{
    [STAThread]
    private static int Main()
    {
        int initialized = Native.OleInitialize(IntPtr.Zero);
        string stage = "initialize";
        try
        {
            Marshal.ThrowExceptionForHR(initialized);
            stage = "descriptors";
            var files = JsonSerializer.Deserialize<OfferedFile[]>(Console.In.ReadToEnd(), new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            if (files == null || files.Length is < 1 or > 10000) throw new InvalidDataException();
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var file in files)
            {
                var uri = new Uri(file.Url);
                if (file.Name.Length is < 1 or > 259 || file.Name.Contains('\\') ||
                    file.Name.Split('/').Any(part => string.IsNullOrEmpty(part) || part is "." or ".." || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) ||
                    !names.Add(file.Name) || file.Size < 0 || uri.Scheme != "http" || uri.Host != "127.0.0.1")
                    throw new InvalidDataException("Invalid drag file.");
            }
            // If the user released during process startup, cancel without reading any bytes.
            if ((Native.GetAsyncKeyState(1) & 0x8000) == 0) return 0;
            var source = new DropSource(Native.GetAncestor(Native.GetForegroundWindow(), 2));
            using var data = new RemoteFiles(files, source);
            stage = "input-handoff";
            // This helper did not receive the source UI's mouse-down message.
            // Share its foreground input queue during OLE tracking so mouse-up
            // and Escape reach this thread. Otherwise the first drag can hang
            // and hold Windows' drag mutex, making later gestures fail E_FAIL.
            uint thread = Native.GetCurrentThreadId();
            uint foregroundThread = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out _);
            if (foregroundThread == 0) return 0;
            bool attached = foregroundThread != 0 && foregroundThread != thread;
            if (attached && !Native.AttachThreadInput(thread, foregroundThread, true))
                throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Cannot attach the drag input queue.");
            int result;
            stage = "drag-loop";
            try { result = Native.DoDragDrop(data, source, 1, out uint effect); }
            finally { if (attached) Native.AttachThreadInput(thread, foregroundThread, false); }
            Marshal.ThrowExceptionForHR(result);
            while (data.Active) { Application.DoEvents(); Thread.Sleep(10); }
            if (data.Failed) Console.Error.WriteLine($"Native file transfer failed (0x{data.FailureCode:X8}).");
            return data.Failed ? 1 : 0;
        }
        catch (Exception error) { Console.Error.WriteLine($"Native file transfer failed at {stage}: {error.GetType().Name} (0x{error.HResult:X8})."); return 1; }
        finally { if (initialized >= 0) Native.OleUninitialize(); }
    }
}
