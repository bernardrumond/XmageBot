package nexusbot;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.UUID;
import java.util.stream.Stream;

public final class WindowsCredentialStoreTest {
    public static void main(String[] args) throws IOException {
        WindowsCredentialStore store = new WindowsCredentialStore("NexusBot/Test/" + UUID.randomUUID());
        String marker = "synthetic-" + UUID.randomUUID();
        char[] first = new char[2560];
        Arrays.fill(first, 'x');
        marker.getChars(0, marker.length(), first, 0);
        char[] second = (marker + "-replacement").toCharArray();

        try {
            require(store.read().isEmpty() && !store.exists(), "Credencial de teste já presente.");
            store.save(first);
            require(store.exists(), "Status após salvar não confirmou a presença.");
            requireKey(store, first);

            store.save(second);
            requireKey(store, second);
            rejectInvalidKey(store, (marker + " inválida").toCharArray(), marker);
            requireKey(store, second);

            require(store.delete(), "A exclusão não confirmou a remoção.");
            require(store.read().isEmpty() && !store.exists(), "Credencial ainda presente após a exclusão.");
            require(!store.delete(), "Excluir novamente deveria indicar ausência.");

            WindowsCredentialStore invalidTarget = new WindowsCredentialStore("x".repeat(32768));
            try {
                invalidTarget.save(second);
                throw new AssertionError("Um alvo de credencial inválido foi aceito.");
            } catch (IOException expected) {
                require(expected.getMessage().equals("Não foi possível acessar o Gerenciador de Credenciais do Windows."),
                        "A mensagem de falha do Windows não foi sanitizada.");
                require(expected.getCause() == null, "Um erro interno apareceu como causa da falha.");
            }

            requireMarkerAbsent(Path.of(args[0]), marker);
            requireMarkerAbsent(Path.of(args[1]), marker);
        } finally {
            Arrays.fill(first, '\0');
            Arrays.fill(second, '\0');
            store.delete();
        }
        System.out.println("Teste do Gerenciador de Credenciais aprovado.");
    }

    private static void rejectInvalidKey(WindowsCredentialStore store, char[] invalid, String marker) throws IOException {
        try {
            store.save(invalid);
            throw new AssertionError("Uma chave inválida foi aceita.");
        } catch (IllegalArgumentException expected) {
            require(!expected.getMessage().contains(marker), "A mensagem de validação continha a chave.");
        } finally {
            Arrays.fill(invalid, '\0');
        }
    }

    private static void requireKey(WindowsCredentialStore store, char[] expected) throws IOException {
        char[] actual = store.read().orElseThrow(() -> new AssertionError("A leitura não encontrou a credencial."));
        try {
            require(Arrays.equals(actual, expected), "O valor lido não corresponde à chave salva.");
        } finally {
            Arrays.fill(actual, '\0');
        }
    }

    private static void requireMarkerAbsent(Path directory, String marker) throws IOException {
        byte[] encoded = marker.getBytes(StandardCharsets.UTF_16LE);
        String wideMarker = new String(encoded, StandardCharsets.ISO_8859_1);
        try (Stream<Path> paths = Files.walk(directory)) {
            for (Path file : paths.filter(Files::isRegularFile).toList()) {
                String contents = new String(Files.readAllBytes(file), StandardCharsets.ISO_8859_1);
                require(!contents.contains(marker) && !contents.contains(wideMarker),
                        "O marcador da chave foi encontrado em um arquivo.");
            }
        }
    }

    private static void require(boolean condition, String message) {
        if (!condition) {
            throw new AssertionError(message);
        }
    }
}
