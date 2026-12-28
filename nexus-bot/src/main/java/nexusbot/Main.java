package nexusbot;

import java.io.Console;
import java.io.IOException;
import java.util.Arrays;

public final class Main {
    private Main() {
    }

    public static void main(String[] args) {
        if (args.length == 0) {
            System.out.println("Nexus Bot");
            return;
        }
        if (args.length != 2 || !args[0].equals("chave")) {
            printUsage();
            System.exit(1);
        }

        WindowsCredentialStore credentials = new WindowsCredentialStore();
        try {
            switch (args[1]) {
                case "salvar" -> saveKey(credentials);
                case "status" -> System.out.println(credentials.exists() ? "Chave configurada." : "Nenhuma chave configurada.");
                case "apagar" -> System.out.println(credentials.delete() ? "Chave apagada." : "Nenhuma chave configurada.");
                default -> {
                    printUsage();
                    System.exit(1);
                }
            }
        } catch (IOException | IllegalArgumentException failure) {
            System.err.println(failure.getMessage());
            System.exit(1);
        }
    }

    private static void saveKey(WindowsCredentialStore credentials) throws IOException {
        Console console = System.console();
        if (console == null) {
            throw new IOException("Abra um terminal interativo para inserir a chave com segurança.");
        }
        char[] key = console.readPassword("Chave da API da OpenAI: ");
        if (key == null) {
            throw new IOException("Entrada da chave cancelada.");
        }
        try {
            credentials.save(key);
            System.out.println("Chave salva.");
        } finally {
            Arrays.fill(key, '\0');
        }
    }

    private static void printUsage() {
        System.err.println("Uso: java -jar nexus-bot.jar chave [salvar|status|apagar]");
    }
}
