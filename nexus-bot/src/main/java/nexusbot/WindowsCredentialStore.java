package nexusbot;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Base64;
import java.util.Optional;
import java.util.concurrent.TimeUnit;

final class WindowsCredentialStore {
    private static final int MAX_KEY_LENGTH = 2560;
    private static final int MISSING = 2;

    private final String target;

    WindowsCredentialStore() {
        this("NexusBot/OpenAI/APIKey");
    }

    WindowsCredentialStore(String target) {
        this.target = target;
    }

    void save(char[] key) throws IOException {
        if (key.length == 0 || key.length > MAX_KEY_LENGTH) {
            throw invalidKey();
        }

        byte[] bytes = new byte[key.length];
        try {
            for (int i = 0; i < key.length; i++) {
                if (key[i] < '!' || key[i] > '~') {
                    throw invalidKey();
                }
                bytes[i] = (byte) key[i];
            }
            run(Operation.WRITE, bytes);
        } finally {
            Arrays.fill(bytes, (byte) 0);
        }
    }

    // The caller owns the in-memory copy and should clear the array after use.
    Optional<char[]> read() throws IOException {
        return Optional.ofNullable(run(Operation.READ, null));
    }

    boolean exists() throws IOException {
        return run(Operation.STATUS, null) != null;
    }

    boolean delete() throws IOException {
        return run(Operation.DELETE, null) != null;
    }

    private char[] run(Operation operation, byte[] key) throws IOException {
        Process process = null;
        try (InputStream script = WindowsCredentialStore.class.getResourceAsStream("credential-store.ps1")) {
            String systemRoot = System.getenv("SystemRoot");
            if (script == null || systemRoot == null) {
                throw storeFailure();
            }
            String encodedScript = Base64.getEncoder().encodeToString(
                    new String(script.readAllBytes(), StandardCharsets.UTF_8).getBytes(StandardCharsets.UTF_16LE));
            Path powershell = Path.of(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
            ProcessBuilder builder = new ProcessBuilder(powershell.toString(), "-NoLogo", "-NoProfile",
                    "-NonInteractive", "-EncodedCommand", encodedScript);
            builder.environment().put("NEXUS_BOT_CREDENTIAL_TARGET", target);
            builder.environment().put("NEXUS_BOT_CREDENTIAL_OPERATION", operation.name());
            builder.redirectError(ProcessBuilder.Redirect.DISCARD);
            if (operation != Operation.READ) {
                builder.redirectOutput(ProcessBuilder.Redirect.DISCARD);
            }
            process = builder.start();
            try (OutputStream input = process.getOutputStream()) {
                if (key != null) {
                    input.write(key);
                }
            }

            // The bridge produces at most 2560 bytes on its private output pipe.
            if (!process.waitFor(20, TimeUnit.SECONDS)) {
                throw storeFailure();
            }
            int exitCode = process.exitValue();
            if (exitCode == MISSING && operation != Operation.WRITE) {
                return null;
            }
            if (exitCode != 0) {
                throw storeFailure();
            }
            if (operation == Operation.READ) {
                try (InputStream output = process.getInputStream()) {
                    return readKey(output);
                }
            }
            return new char[0];
        } catch (IOException failure) {
            throw storeFailure();
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            throw storeFailure();
        } finally {
            if (process != null && process.isAlive()) {
                process.destroyForcibly();
            }
        }
    }

    private static char[] readKey(InputStream input) throws IOException {
        char[] key = new char[MAX_KEY_LENGTH];
        try {
            int length = 0;
            int value;
            while ((value = input.read()) != -1) {
                if (length == key.length || value < '!' || value > '~') {
                    throw storeFailure();
                }
                key[length++] = (char) value;
            }
            if (length == 0) {
                throw storeFailure();
            }
            return Arrays.copyOf(key, length);
        } finally {
            Arrays.fill(key, '\0');
        }
    }

    private static IllegalArgumentException invalidKey() {
        return new IllegalArgumentException("A chave deve conter de 1 a 2560 caracteres ASCII visíveis, sem espaços.");
    }

    private static IOException storeFailure() {
        return new IOException("Não foi possível acessar o Gerenciador de Credenciais do Windows.");
    }

    private enum Operation {
        WRITE, READ, STATUS, DELETE
    }
}
