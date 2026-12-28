$ErrorActionPreference = 'Stop'

try {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;

public static class NexusBotCredentials
{
    private const int Generic = 1;
    private const int LocalMachine = 2;
    private const int NotFound = 1168;
    private const int Success = 0;
    private const int Missing = 2;
    private const int Failure = 3;
    private const int MaxBlobSize = 2560;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential
    {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CredWriteW(ref Credential credential, int flags);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CredReadW(string target, int type, int flags, out IntPtr credential);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CredDeleteW(string target, int type, int flags);

    [DllImport("advapi32.dll", ExactSpelling = true)]
    private static extern void CredFree(IntPtr buffer);

    public static int Run(string operation, string target)
    {
        switch (operation)
        {
            case "WRITE": return Write(target);
            case "READ": return Read(target, true);
            case "STATUS": return Read(target, false);
            case "DELETE": return CredDeleteW(target, Generic, 0) ? Success : MissingOrFailure();
            default: return Failure;
        }
    }

    private static int Write(string target)
    {
        byte[] blob = new byte[MaxBlobSize];
        GCHandle pinned = GCHandle.Alloc(blob, GCHandleType.Pinned);
        try
        {
            using (Stream input = Console.OpenStandardInput())
            {
                int length = 0;
                int received;
                while (length < blob.Length && (received = input.Read(blob, length, blob.Length - length)) > 0)
                {
                    length += received;
                }
                if (length == 0 || input.ReadByte() != -1)
                {
                    return Failure;
                }

                var credential = new Credential
                {
                    Type = Generic,
                    TargetName = target,
                    CredentialBlobSize = length,
                    CredentialBlob = pinned.AddrOfPinnedObject(),
                    Persist = LocalMachine,
                    UserName = "OpenAI"
                };
                return CredWriteW(ref credential, 0) ? Success : Failure;
            }
        }
        finally
        {
            Array.Clear(blob, 0, blob.Length);
            pinned.Free();
        }
    }

    private static int Read(string target, bool export)
    {
        IntPtr buffer;
        if (!CredReadW(target, Generic, 0, out buffer))
        {
            return MissingOrFailure();
        }

        try
        {
            var credential = (Credential)Marshal.PtrToStructure(buffer, typeof(Credential));
            int length = credential.CredentialBlobSize;
            if (length < 1 || length > MaxBlobSize || credential.CredentialBlob == IntPtr.Zero)
            {
                return Failure;
            }
            try
            {
                if (export)
                {
                    byte[] blob = new byte[length];
                    try
                    {
                        Marshal.Copy(credential.CredentialBlob, blob, 0, length);
                        using (Stream output = Console.OpenStandardOutput())
                        {
                            output.Write(blob, 0, length);
                            output.Flush();
                        }
                    }
                    finally
                    {
                        Array.Clear(blob, 0, blob.Length);
                    }
                }
                return Success;
            }
            finally
            {
                for (int i = 0; i < length; i++)
                {
                    Marshal.WriteByte(credential.CredentialBlob, i, 0);
                }
            }
        }
        finally
        {
            CredFree(buffer);
        }
    }

    private static int MissingOrFailure()
    {
        return Marshal.GetLastWin32Error() == NotFound ? Missing : Failure;
    }
}
'@
    exit [NexusBotCredentials]::Run($env:NEXUS_BOT_CREDENTIAL_OPERATION, $env:NEXUS_BOT_CREDENTIAL_TARGET)
} catch {
    exit 3
}
