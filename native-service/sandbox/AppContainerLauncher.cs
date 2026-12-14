using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

internal static class Program
{
    internal const int ErrorAlreadyExists = 183;
    internal const int Infinite = -1;
    internal const int WaitObject0 = 0;
    internal const int JobObjectExtendedLimitInformation = 9;
    internal const uint JobObjectLimitKillOnJobClose = 0x00002000;
    internal const uint StartfUseStdHandles = 0x00000100;
    internal const uint CreateSuspended = 0x00000004;
    internal const uint CreateNoWindow = 0x08000000;
    internal const uint ExtendedStartupInfoPresent = 0x00080000;
    internal const uint GenericRead = 0x80000000;
    internal const uint GenericWrite = 0x40000000;
    internal const uint FileShareRead = 0x00000001;
    internal const uint FileShareWrite = 0x00000002;
    internal const uint OpenExisting = 3;
    internal const long ProcThreadAttributeHandleList = 0x00020002;
    internal const long ProcThreadAttributeSecurityCapabilities = 0x00020009;

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 2 && args[0] == "--cleanup-window-acl")
            {
                WindowsAppContainer.Cleanup(args[1]);
                Console.WriteLine("APP_CONTAINER_WINDOW_ACL_REMOVED");
                return 0;
            }
            SandboxOptions options = SandboxOptions.Parse(args);
            using (WindowsAppContainer container = WindowsAppContainer.Create(options.ProfileName))
            {
                container.GrantReadOptions(options.ReadRoots);
                container.GrantWriteOptions(options.WriteRoots);
                string tempPoolFile = container.PrepareTempPool(options.WorkingDirectory);
                Environment.SetEnvironmentVariable(
                    "LFT_SANDBOX_TEMP_POOL_FILE",
                    tempPoolFile);

                using (JobObject job = JobObject.CreateKillOnClose())
                using (InheritableNullHandle input = InheritableNullHandle.Create())
                using (AnonymousPipeServerStream output = new AnonymousPipeServerStream(
                    PipeDirection.In,
                    HandleInheritability.Inheritable))
                using (AnonymousPipeServerStream error = new AnonymousPipeServerStream(
                    PipeDirection.In,
                    HandleInheritability.Inheritable))
                {
                    IntPtr outputClient = output.ClientSafePipeHandle.DangerousGetHandle();
                    IntPtr errorClient = error.ClientSafePipeHandle.DangerousGetHandle();
                    ProcessHandle process = WindowsProcess.CreateInContainer(
                        container,
                        options,
                        input.Handle,
                        outputClient,
                        errorClient);

                    output.DisposeLocalCopyOfClientHandle();
                    error.DisposeLocalCopyOfClientHandle();
                    try
                    {
                        job.Assign(process.Process);
                        WindowsProcess.Resume(process.Thread);
                    }
                    catch
                    {
                        process.Terminate();
                        throw;
                    }

                    Task outputCopy = Task.Run(delegate { output.CopyTo(Console.OpenStandardOutput()); });
                    Task errorCopy = Task.Run(delegate { error.CopyTo(Console.OpenStandardError()); });
                    WindowsProcess.WaitForExit(process.Process);
                    outputCopy.GetAwaiter().GetResult();
                    errorCopy.GetAwaiter().GetResult();
                    Console.Out.Flush();
                    Console.Error.Flush();
                    return WindowsProcess.GetExitCode(process.Process);
                }
            }
        }
        catch (Exception exception)
        {
            Console.Error.WriteLine("APP_CONTAINER_LAUNCH_FAILED: " + exception.Message);
            return 125;
        }
    }
}

internal sealed class SandboxOptions
{
    internal string ProfileName { get; private set; }
    internal string WorkingDirectory { get; private set; }
    internal List<string> ReadRoots { get; private set; }
    internal List<string> WriteRoots { get; private set; }
    internal string Command { get; private set; }
    internal List<string> Arguments { get; private set; }

    private SandboxOptions()
    {
        ReadRoots = new List<string>();
        WriteRoots = new List<string>();
        Arguments = new List<string>();
    }

    internal static SandboxOptions Parse(string[] args)
    {
        SandboxOptions options = new SandboxOptions();
        int index = 0;
        while (index < args.Length)
        {
            string arg = args[index++];
            if (arg == "--")
            {
                if (index >= args.Length)
                    throw new ArgumentException("Missing sandbox target command.");
                options.Command = args[index++];
                while (index < args.Length)
                    options.Arguments.Add(args[index++]);
                break;
            }
            if (index >= args.Length)
                throw new ArgumentException("Missing value for " + arg + ".");
            string value = args[index++];
            if (arg == "--profile")
                options.ProfileName = value;
            else if (arg == "--work-dir")
                options.WorkingDirectory = value;
            else if (arg == "--read-root")
                options.ReadRoots.Add(value);
            else if (arg == "--write-root")
                options.WriteRoots.Add(value);
            else
                throw new ArgumentException("Unknown argument " + arg + ".");
        }

        if (String.IsNullOrWhiteSpace(options.ProfileName) ||
            options.ProfileName.Length > 64)
            throw new ArgumentException("AppContainer profile name is invalid.");
        if (String.IsNullOrWhiteSpace(options.WorkingDirectory) ||
            !Directory.Exists(options.WorkingDirectory))
            throw new ArgumentException("Sandbox working directory does not exist.");
        if (String.IsNullOrWhiteSpace(options.Command) ||
            !File.Exists(options.Command))
            throw new ArgumentException("Sandbox target command does not exist.");
        return options;
    }
}

internal sealed class WindowsAppContainer : IDisposable
{
    private IntPtr sid;

    private WindowsAppContainer(IntPtr value)
    {
        sid = value;
    }

    internal static WindowsAppContainer Create(string name)
    {
        IntPtr value;
        int result = NativeMethods.CreateAppContainerProfile(
            name,
            name,
            "Local File Toolbox native engine isolation",
            IntPtr.Zero,
            0,
            out value);
        if (result != 0)
        {
            int derived = NativeMethods.DeriveAppContainerSidFromAppContainerName(name, out value);
            if (derived != 0)
                throw new InvalidOperationException(
                    "CreateAppContainerProfile failed: " + result + "; derive SID failed: " + derived + ".");
        }
        return new WindowsAppContainer(value);
    }

    internal static void Cleanup(string name)
    {
        IntPtr value;
        int derived = NativeMethods.DeriveAppContainerSidFromAppContainerName(name, out value);
        if (derived != 0)
            throw new InvalidOperationException("DeriveAppContainerSidFromAppContainerName failed: " + derived + ".");
        try
        {
            RemoveWindowObject(value, NativeMethods.GetProcessWindowStation(), "window station");
            RemoveWindowObject(value, NativeMethods.GetThreadDesktop(NativeMethods.GetCurrentThreadId()), "desktop");
        }
        finally
        {
            NativeMethods.FreeSid(value);
        }
        int deleted = NativeMethods.DeleteAppContainerProfile(name);
        if (deleted != 0 && deleted != Program.ErrorAlreadyExists)
            throw new InvalidOperationException("DeleteAppContainerProfile failed: " + deleted + ".");
    }

    internal void GrantReadOptions(IEnumerable<string> roots)
    {
        GrantPaths(roots, FileSystemRights.ReadAndExecute);
    }

    internal void GrantWriteOptions(IEnumerable<string> roots)
    {
        GrantPaths(roots, FileSystemRights.FullControl);
        foreach (string root in roots.Where(Directory.Exists))
            MarkLowIntegrity(root);
    }

    internal string PrepareTempPool(string root)
    {
        const int poolSize = 64;
        string poolFile = Path.Combine(root, "sandbox-temp-pool.txt");
        foreach (string existing in Directory.GetDirectories(root, "lft-temp-*"))
            Directory.Delete(existing, true);
        if (File.Exists(poolFile))
            File.Delete(poolFile);

        List<string> directories = new List<string>();
        for (int index = 0; index < poolSize; index++)
        {
            string directory = Path.Combine(
                root,
                "lft-temp-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            directories.Add(directory);
        }
        GrantWriteOptions(directories);
        File.WriteAllLines(poolFile, directories);
        GrantPaths(new[] { poolFile }, FileSystemRights.ReadAndExecute);
        return poolFile;
    }

    internal IntPtr Sid
    {
        get { return sid; }
    }

    public void Dispose()
    {
        if (sid != IntPtr.Zero)
        {
            NativeMethods.FreeSid(sid);
            sid = IntPtr.Zero;
        }
    }

    private void GrantPaths(IEnumerable<string> roots, FileSystemRights rights)
    {
        SecurityIdentifier identifier = new SecurityIdentifier(sid);
        foreach (string root in roots.Where(path => !String.IsNullOrWhiteSpace(path)).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (Directory.Exists(root))
            {
                DirectoryInfo directory = new DirectoryInfo(root);
                DirectorySecurity security = directory.GetAccessControl(AccessControlSections.Access);
                security.AddAccessRule(new FileSystemAccessRule(
                    identifier,
                    rights,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None,
                    AccessControlType.Allow));
                directory.SetAccessControl(security);
            }
            else if (File.Exists(root))
            {
                FileInfo file = new FileInfo(root);
                FileSecurity security = file.GetAccessControl(AccessControlSections.Access);
                security.AddAccessRule(new FileSystemAccessRule(
                    identifier,
                    rights,
                    AccessControlType.Allow));
                file.SetAccessControl(security);
            }
        }
    }

    private static void RemoveWindowObject(IntPtr targetSid, IntPtr handle, string label)
    {
        if (handle == IntPtr.Zero)
            throw new InvalidOperationException("Handle is missing for " + label + ".");
        IntPtr oldDacl;
        IntPtr securityDescriptor;
        uint status = NativeMethods.GetSecurityInfo(
            handle,
            NativeMethods.SeWindowObject,
            NativeMethods.DaclSecurityInformation,
            IntPtr.Zero,
            IntPtr.Zero,
            out oldDacl,
            IntPtr.Zero,
            out securityDescriptor);
        if (status != 0)
            throw new InvalidOperationException("GetSecurityInfo failed for " + label + ": " + status + ".");

        try
        {
            if (oldDacl == IntPtr.Zero)
                return;
            NativeMethods.AclHeader header =
                (NativeMethods.AclHeader)Marshal.PtrToStructure(
                    oldDacl,
                    typeof(NativeMethods.AclHeader));
            IntPtr newDacl = Marshal.AllocHGlobal(header.Size);
            try
            {
                if (!NativeMethods.InitializeAcl(newDacl, header.Size, header.Revision))
                    throw new InvalidOperationException(
                        "InitializeAcl failed for " + label + ": " + Marshal.GetLastWin32Error() + ".");
                IntPtr cursor = IntPtr.Add(oldDacl, Marshal.SizeOf(typeof(NativeMethods.AclHeader)));
                for (int index = 0; index < header.AceCount; index++)
                {
                    NativeMethods.AceHeader ace =
                        (NativeMethods.AceHeader)Marshal.PtrToStructure(
                            cursor,
                            typeof(NativeMethods.AceHeader));
                    bool remove = ace.Type == NativeMethods.AccessAllowedAceType &&
                        NativeMethods.EqualSid(targetSid, IntPtr.Add(cursor, 8));
                    if (!remove)
                    {
                        if (!NativeMethods.AddAce(newDacl, 2, 0, cursor, ace.Size))
                            throw new InvalidOperationException(
                                "AddAce failed for " + label + ": " + Marshal.GetLastWin32Error() + ".");
                    }
                    cursor = IntPtr.Add(cursor, ace.Size);
                }
                status = NativeMethods.SetSecurityInfo(
                    handle,
                    NativeMethods.SeWindowObject,
                    NativeMethods.DaclSecurityInformation,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    newDacl,
                    IntPtr.Zero);
                if (status != 0)
                    throw new InvalidOperationException("SetSecurityInfo failed for " + label + ": " + status + ".");
            }
            finally
            {
                Marshal.FreeHGlobal(newDacl);
            }
        }
        finally
        {
            NativeMethods.LocalFree(securityDescriptor);
        }
    }

    private static void MarkLowIntegrity(string path)
    {
        IntPtr descriptor;
        ulong descriptorSize;
        if (!NativeMethods.ConvertStringSecurityDescriptorToSecurityDescriptor(
            "S:(ML;OICI;NW;;;LW)",
            1,
            out descriptor,
            out descriptorSize))
            throw new InvalidOperationException(
                "ConvertStringSecurityDescriptorToSecurityDescriptor failed: " +
                Marshal.GetLastWin32Error() + ".");
        try
        {
            if (!NativeMethods.SetFileSecurity(
                path,
                NativeMethods.LabelSecurityInformation,
                descriptor))
                throw new InvalidOperationException(
                    "SetFileSecurity label failed for " + path + ": " +
                    Marshal.GetLastWin32Error() + ".");
        }
        finally
        {
            NativeMethods.LocalFree(descriptor);
        }
    }
}

internal static class WindowsProcess
{
    internal static ProcessHandle CreateInContainer(
        WindowsAppContainer container,
        SandboxOptions options,
        IntPtr input,
        IntPtr output,
        IntPtr error)
    {
        IntPtr attributeSize = IntPtr.Zero;
        NativeMethods.InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref attributeSize);
        IntPtr attributes = Marshal.AllocHGlobal(attributeSize);
        IntPtr securityCapabilities = Marshal.AllocHGlobal(
            Marshal.SizeOf(typeof(NativeMethods.SecurityCapabilities)));
        IntPtr inheritedHandles = Marshal.AllocHGlobal(IntPtr.Size * 3);
        try
        {
            NativeMethods.SecurityCapabilities capabilities = new NativeMethods.SecurityCapabilities();
            capabilities.AppContainerSid = container.Sid;
            Marshal.StructureToPtr(capabilities, securityCapabilities, false);
            Marshal.WriteIntPtr(inheritedHandles, 0, input);
            Marshal.WriteIntPtr(inheritedHandles, IntPtr.Size, output);
            Marshal.WriteIntPtr(inheritedHandles, IntPtr.Size * 2, error);

            if (!NativeMethods.InitializeProcThreadAttributeList(attributes, 2, 0, ref attributeSize))
                throw Win32("InitializeProcThreadAttributeList");
            if (!NativeMethods.UpdateProcThreadAttribute(
                attributes,
                0,
                (IntPtr)Program.ProcThreadAttributeSecurityCapabilities,
                securityCapabilities,
                (IntPtr)Marshal.SizeOf(typeof(NativeMethods.SecurityCapabilities)),
                IntPtr.Zero,
                IntPtr.Zero))
                throw Win32("UpdateProcThreadAttribute(security capabilities)");
            if (!NativeMethods.UpdateProcThreadAttribute(
                attributes,
                0,
                (IntPtr)Program.ProcThreadAttributeHandleList,
                inheritedHandles,
                (IntPtr)(IntPtr.Size * 3),
                IntPtr.Zero,
                IntPtr.Zero))
                throw Win32("UpdateProcThreadAttribute(handle list)");

            NativeMethods.StartupInfoEx startup = new NativeMethods.StartupInfoEx();
            startup.StartupInfo.Size = Marshal.SizeOf(typeof(NativeMethods.StartupInfoEx));
            startup.StartupInfo.Flags = unchecked((int)Program.StartfUseStdHandles);
            startup.StartupInfo.StandardInput = input;
            startup.StartupInfo.StandardOutput = output;
            startup.StartupInfo.StandardError = error;
            startup.AttributeList = attributes;

            StringBuilder commandLine = new StringBuilder(WindowsCommandLine.Build(options.Command, options.Arguments));
            uint flags = Program.ExtendedStartupInfoPresent |
                Program.CreateSuspended |
                Program.CreateNoWindow;
            NativeMethods.ProcessInformation process;
            if (!NativeMethods.CreateProcess(
                options.Command,
                commandLine,
                IntPtr.Zero,
                IntPtr.Zero,
                true,
                flags,
                IntPtr.Zero,
                options.WorkingDirectory,
                ref startup,
                out process))
                throw Win32("CreateProcess(AppContainer)");
            return new ProcessHandle(process.Process, process.Thread);
        }
        finally
        {
            NativeMethods.DeleteProcThreadAttributeList(attributes);
            Marshal.FreeHGlobal(attributes);
            Marshal.FreeHGlobal(securityCapabilities);
            Marshal.FreeHGlobal(inheritedHandles);
        }
    }

    internal static void Resume(IntPtr thread)
    {
        if (NativeMethods.ResumeThread(thread) == UInt32.MaxValue)
            throw Win32("ResumeThread");
    }

    internal static void WaitForExit(IntPtr process)
    {
        uint result = NativeMethods.WaitForSingleObject(process, Program.Infinite);
        if (result != Program.WaitObject0)
            throw new InvalidOperationException("WaitForSingleObject failed: " + result + ".");
    }

    internal static int GetExitCode(IntPtr process)
    {
        uint code;
        if (!NativeMethods.GetExitCodeProcess(process, out code))
            throw Win32("GetExitCodeProcess");
        return unchecked((int)code);
    }

    private static Exception Win32(string operation)
    {
        return new InvalidOperationException(operation + " failed: " + Marshal.GetLastWin32Error() + ".");
    }
}

internal static class WindowsCommandLine
{
    internal static string Build(string executable, IEnumerable<string> arguments)
    {
        StringBuilder builder = new StringBuilder();
        Append(builder, executable);
        foreach (string argument in arguments)
        {
            builder.Append(' ');
            Append(builder, argument);
        }
        return builder.ToString();
    }

    private static void Append(StringBuilder builder, string argument)
    {
        builder.Append('"');
        int backslashes = 0;
        foreach (char character in argument)
        {
            if (character == '\\')
            {
                backslashes++;
            }
            else if (character == '"')
            {
                builder.Append('\\', backslashes * 2 + 1);
                builder.Append('"');
                backslashes = 0;
            }
            else
            {
                builder.Append('\\', backslashes);
                builder.Append(character);
                backslashes = 0;
            }
        }
        builder.Append('\\', backslashes * 2);
        builder.Append('"');
    }
}

internal sealed class ProcessHandle : IDisposable
{
    internal IntPtr Process { get; private set; }
    internal IntPtr Thread { get; private set; }

    internal ProcessHandle(IntPtr process, IntPtr thread)
    {
        Process = process;
        Thread = thread;
    }

    internal void Terminate()
    {
        if (Process != IntPtr.Zero)
            NativeMethods.TerminateProcess(Process, 1);
    }

    public void Dispose()
    {
        if (Thread != IntPtr.Zero)
            NativeMethods.CloseHandle(Thread);
        if (Process != IntPtr.Zero)
            NativeMethods.CloseHandle(Process);
        Thread = IntPtr.Zero;
        Process = IntPtr.Zero;
    }
}

internal sealed class JobObject : IDisposable
{
    private IntPtr handle;

    private JobObject(IntPtr value)
    {
        handle = value;
    }

    internal static JobObject CreateKillOnClose()
    {
        IntPtr job = NativeMethods.CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
            throw new InvalidOperationException("CreateJobObject failed: " + Marshal.GetLastWin32Error() + ".");

        NativeMethods.JobObjectExtendedLimitInformation information =
            new NativeMethods.JobObjectExtendedLimitInformation();
        information.BasicLimitInformation.LimitFlags = Program.JobObjectLimitKillOnJobClose;
        int size = Marshal.SizeOf(typeof(NativeMethods.JobObjectExtendedLimitInformation));
        IntPtr pointer = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(information, pointer, false);
            if (!NativeMethods.SetInformationJobObject(
                job,
                Program.JobObjectExtendedLimitInformation,
                pointer,
                (uint)size))
            {
                NativeMethods.CloseHandle(job);
                throw new InvalidOperationException(
                    "SetInformationJobObject failed: " + Marshal.GetLastWin32Error() + ".");
            }
        }
        finally
        {
            Marshal.FreeHGlobal(pointer);
        }
        return new JobObject(job);
    }

    internal void Assign(IntPtr process)
    {
        if (!NativeMethods.AssignProcessToJobObject(handle, process))
            throw new InvalidOperationException("AssignProcessToJobObject failed: " + Marshal.GetLastWin32Error() + ".");
    }

    public void Dispose()
    {
        if (handle != IntPtr.Zero)
            NativeMethods.CloseHandle(handle);
        handle = IntPtr.Zero;
    }
}

internal sealed class InheritableNullHandle : IDisposable
{
    internal IntPtr Handle { get; private set; }

    private InheritableNullHandle(IntPtr value)
    {
        Handle = value;
    }

    internal static InheritableNullHandle Create()
    {
        NativeMethods.SecurityAttributes attributes = new NativeMethods.SecurityAttributes();
        attributes.Length = Marshal.SizeOf(typeof(NativeMethods.SecurityAttributes));
        attributes.InheritHandle = 1;
        IntPtr handle = NativeMethods.CreateFile(
            "NUL",
            Program.GenericRead | Program.GenericWrite,
            Program.FileShareRead | Program.FileShareWrite,
            ref attributes,
            Program.OpenExisting,
            0,
            IntPtr.Zero);
        if (handle == new IntPtr(-1))
            throw new InvalidOperationException("CreateFile(NUL) failed: " + Marshal.GetLastWin32Error() + ".");
        return new InheritableNullHandle(handle);
    }

    public void Dispose()
    {
        if (Handle != new IntPtr(-1))
            NativeMethods.CloseHandle(Handle);
        Handle = new IntPtr(-1);
    }
}

internal static class NativeMethods
{
    internal const int SeWindowObject = 7;
    internal const uint DaclSecurityInformation = 0x00000004;
    internal const uint LabelSecurityInformation = 0x00000010;
    internal const byte AccessAllowedAceType = 0;

    [StructLayout(LayoutKind.Sequential)]
    internal struct SecurityCapabilities
    {
        internal IntPtr AppContainerSid;
        internal IntPtr Capabilities;
        internal uint CapabilityCount;
        internal uint Reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal struct StartupInfo
    {
        internal int Size;
        internal string Reserved;
        internal string Desktop;
        internal string Title;
        internal int X;
        internal int Y;
        internal int XSize;
        internal int YSize;
        internal int XCountChars;
        internal int YCountChars;
        internal int FillAttribute;
        internal int Flags;
        internal short ShowWindow;
        internal short Reserved2Size;
        internal IntPtr Reserved2;
        internal IntPtr StandardInput;
        internal IntPtr StandardOutput;
        internal IntPtr StandardError;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal struct StartupInfoEx
    {
        internal StartupInfo StartupInfo;
        internal IntPtr AttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct ProcessInformation
    {
        internal IntPtr Process;
        internal IntPtr Thread;
        internal int ProcessId;
        internal int ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct AclHeader
    {
        internal byte Revision;
        internal byte Reserved;
        internal ushort Size;
        internal ushort AceCount;
        internal ushort Reserved2;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct AceHeader
    {
        internal byte Type;
        internal byte Flags;
        internal ushort Size;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct SecurityAttributes
    {
        internal int Length;
        internal int InheritHandle;
        internal IntPtr SecurityDescriptor;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct LargeInteger
    {
        internal uint Low;
        internal int High;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct IoCounters
    {
        internal ulong ReadOperationCount;
        internal ulong WriteOperationCount;
        internal ulong OtherOperationCount;
        internal ulong ReadTransferCount;
        internal ulong WriteTransferCount;
        internal ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct JobObjectBasicLimitInformation
    {
        internal LargeInteger PerProcessUserTimeLimit;
        internal LargeInteger PerJobUserTimeLimit;
        internal uint LimitFlags;
        internal UIntPtr MinimumWorkingSetSize;
        internal UIntPtr MaximumWorkingSetSize;
        internal uint ActiveProcessLimit;
        internal UIntPtr Affinity;
        internal uint PriorityClass;
        internal uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct JobObjectExtendedLimitInformation
    {
        internal JobObjectBasicLimitInformation BasicLimitInformation;
        internal IoCounters IoInfo;
        internal UIntPtr ProcessMemoryLimit;
        internal UIntPtr JobMemoryLimit;
        internal UIntPtr PeakProcessMemoryUsed;
        internal UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    internal static extern int CreateAppContainerProfile(
        string name,
        string displayName,
        string description,
        IntPtr capabilities,
        uint capabilityCount,
        out IntPtr sid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    internal static extern int DeriveAppContainerSidFromAppContainerName(
        string name,
        out IntPtr sid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    internal static extern int DeleteAppContainerProfile(string name);

    [DllImport("advapi32.dll")]
    internal static extern IntPtr FreeSid(IntPtr sid);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern bool InitializeProcThreadAttributeList(
        IntPtr list,
        int count,
        int flags,
        ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern bool UpdateProcThreadAttribute(
        IntPtr list,
        uint flags,
        IntPtr attribute,
        IntPtr value,
        IntPtr size,
        IntPtr previousValue,
        IntPtr returnSize);

    [DllImport("kernel32.dll")]
    internal static extern void DeleteProcThreadAttributeList(IntPtr list);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    internal static extern bool CreateProcess(
        string applicationName,
        StringBuilder commandLine,
        IntPtr processAttributes,
        IntPtr threadAttributes,
        bool inheritHandles,
        uint creationFlags,
        IntPtr environment,
        string currentDirectory,
        ref StartupInfoEx startupInfo,
        out ProcessInformation processInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern uint WaitForSingleObject(IntPtr handle, int milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern bool TerminateProcess(IntPtr process, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern bool SetInformationJobObject(
        IntPtr job,
        int informationClass,
        IntPtr information,
        uint informationLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    internal static extern IntPtr CreateFile(
        string fileName,
        uint desiredAccess,
        uint shareMode,
        ref SecurityAttributes securityAttributes,
        uint creationDisposition,
        uint flagsAndAttributes,
        IntPtr templateFile);

    [DllImport("user32.dll")]
    internal static extern IntPtr GetProcessWindowStation();

    [DllImport("user32.dll")]
    internal static extern IntPtr GetThreadDesktop(uint threadId);

    [DllImport("kernel32.dll")]
    internal static extern uint GetCurrentThreadId();

    [DllImport("advapi32.dll")]
    internal static extern uint GetSecurityInfo(
        IntPtr handle,
        int objectType,
        uint securityInformation,
        IntPtr owner,
        IntPtr group,
        out IntPtr dacl,
        IntPtr sacl,
        out IntPtr securityDescriptor);

    [DllImport("advapi32.dll")]
    internal static extern uint SetSecurityInfo(
        IntPtr handle,
        int objectType,
        uint securityInformation,
        IntPtr owner,
        IntPtr group,
        IntPtr dacl,
        IntPtr sacl);

    [DllImport("advapi32.dll")]
    internal static extern bool EqualSid(IntPtr sid1, IntPtr sid2);

    [DllImport("advapi32.dll")]
    internal static extern bool InitializeAcl(IntPtr acl, int size, byte revision);

    [DllImport("advapi32.dll")]
    internal static extern bool AddAce(
        IntPtr acl,
        int revision,
        uint startingIndex,
        IntPtr ace,
        uint aceSize);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    internal static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(
        string stringSecurityDescriptor,
        uint stringSecurityDescriptorLength,
        out IntPtr securityDescriptor,
        out ulong securityDescriptorSize);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    internal static extern bool SetFileSecurity(
        string fileName,
        uint securityInformation,
        IntPtr securityDescriptor);

    [DllImport("kernel32.dll")]
    internal static extern IntPtr LocalFree(IntPtr memory);
}
