import com.google.gson.*;
import mage.cards.*;
import java.util.*;
import java.io.*;
import java.nio.charset.StandardCharsets;

// Executado com o JAR da ponte, em diretório temporário isolado.
class NexusCards {
    static String key(String name) {
        return name.replace("’", "'").toLowerCase(Locale.ROOT).split(" // ")[0].trim();
    }
    static Map<String,Object> face(Card c) {
        var data = new LinkedHashMap<String,Object>();
        data.put("name", c.getName());
        data.put("mana", c.getManaCostSymbols());
        data.put("type", c.getSuperType() + " " + c.getCardType() + " " + c.getSubtype());
        if (c.isCreature()) data.put("pt", c.getPower() + "/" + c.getToughness());
        if (c.isPlaneswalker()) data.put("loyalty", c.getStartingLoyalty());
        data.put("rules", c.getRules());
        return data;
    }
    public static void main(String[] args) throws Exception {
        var gson = new Gson();
        var rows = gson.fromJson(new InputStreamReader(System.in, StandardCharsets.UTF_8), JsonObject[].class);
        record Printing(String code, ExpansionSet.SetCardInfo info) {}
        var index = new HashMap<String, List<Printing>>();
        for (var row : rows) index.put(key(row.get("cardName").getAsString()), new ArrayList<>());
        new TreeMap<>(Sets.getInstance()).forEach((code, set) -> {
            for (var info : set.getSetCardInfo()) {
                var matches = index.get(key(info.getName()));
                if (matches != null && info.getCardClass() != null) matches.add(new Printing(code, info));
            }
        });
        var result = new ArrayList<Object>();
        for (var row : rows) {
            String name = key(row.get("cardName").getAsString());
            Card card = null;
            for (var entry : index.get(name)) {
                String code = entry.code();
                var info = entry.info();
                if (row.has("setCode") && !code.equals(row.get("setCode").getAsString())) continue;
                if (row.has("cardNumber") && !info.getCardNumber().equals(row.get("cardNumber").getAsString())) continue;
                var print = new CardSetInfo(info.getName(), code, info.getCardNumber(), info.getRarity(), info.getGraphicInfo());
                card = (Card) info.getCardClass().getConstructor(UUID.class, CardSetInfo.class).newInstance(null, print);
                break;
            }
            var faces = new ArrayList<Object>();
            if (card instanceof CardWithHalves halves) {
                faces.add(face(halves.getLeftHalfCard()));
                faces.add(face(halves.getRightHalfCard()));
            } else if (card != null) {
                faces.add(face(card));
                if (card.getSecondCardFace() != null) faces.add(face(card.getSecondCardFace()));
                if (card instanceof CardWithSpellOption option) faces.add(face(option.getSpellCard()));
            }
            result.add(faces);
        }
        System.out.println("NEXUS_JSON=" + gson.toJson(result));
    }
}
