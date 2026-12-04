import { describe, expect, test } from "bun:test";
import { cvLanguageCode, detectCvLanguage } from "../src/server/candidates/cv-language";

const repeat = (s: string, n = 6) => Array(n).fill(s).join(" ");

describe("detectCvLanguage", () => {
  test("English CV that lists German as a spoken language stays English", () => {
    expect(
      detectCvLanguage(
        repeat(
          "Worked on the RAN rollout for a major operator in Germany and led the team. Languages: German, French.",
        ),
      ),
    ).toBe("en");
  });
  test("German CV", () => {
    expect(
      detectCvLanguage(
        repeat(
          "Unterstützung von Endanwendern bei Hard- und Softwareproblemen sowie Pflege der Daten im Klinikum mit dem Team für die Region.",
        ),
      ),
    ).toBe("de");
  });
  test("French CV", () => {
    expect(
      detectCvLanguage(
        repeat(
          "Responsable expérimenté en gestion de projets ERP et du centre de support, avec une expertise dans la mise en place des outils pour les clients.",
        ),
      ),
    ).toBe("fr");
  });
  test("Spanish CV", () => {
    expect(
      detectCvLanguage(
        repeat(
          "Gestioné la infraestructura y los sistemas de la compañía, resolviendo incidencias técnicas para los equipos con una mejora de los procesos.",
        ),
      ),
    ).toBe("es");
  });
  test("too short or empty is unclear", () => {
    expect(detectCvLanguage("RAN engineer, German")).toBeNull();
    expect(detectCvLanguage(null)).toBeNull();
  });
});

describe("cvLanguageCode", () => {
  test("names, codes and endonyms", () => {
    expect(cvLanguageCode("German")).toBe("de");
    expect(cvLanguageCode("deutsch")).toBe("de");
    expect(cvLanguageCode("fr")).toBe("fr");
    expect(cvLanguageCode("Klingon")).toBeNull();
  });
});
