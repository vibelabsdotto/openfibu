/* Substitute for the ERiC library, only for tests. It checks nothing: it
 * reports what it was called with, so the test sees that arguments and
 * structures arrive as C reads them. The certificate file decides the
 * outcome. Nothing is sent. */
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct { char *text; } Buffer;
typedef struct {
  uint32_t version, preview, duplex;
  const char *pdf, *footer;
  void *callback, *data;
} Print;
typedef struct { uint32_t version, certificate; const char *pin; } Encryption;

#ifndef VERSION
#define VERSION "45, 2, 6, 0"
#endif

static char mode[32] = "";
static void put(Buffer *b, const char *text) { free(b->text); b->text = strdup(text); }

int EricInitialisiere(const char *plugins, const char *log) {
  return strstr(plugins, "/plugins") && log ? 0 : 610001301;
}
int EricBeende(void) { return 0; }
int EricVersion(Buffer *b) {
  put(b, "<EricVersion><Bibliothek><Name>libericapi.so</Name><Produktversion>" VERSION "</Produktversion></Bibliothek></EricVersion>");
  return 0;
}
Buffer *EricRueckgabepufferErzeugen(void) { Buffer *b = malloc(sizeof *b); b->text = strdup(""); return b; }
const char *EricRueckgabepufferInhalt(Buffer *b) { return b->text; }
int EricRueckgabepufferFreigeben(Buffer *b) { free(b->text); free(b); return 0; }
int EricHoleFehlerText(int code, Buffer *b) {
  char text[64];
  snprintf(text, sizeof text, "Text zu %d: Prüfung", code);
  put(b, text);
  return 0;
}
int EricGetHandleToCertificate(uint32_t *handle, uint32_t *info, const char *path) {
  FILE *f = fopen(path, "r");
  if (!f || info) return 610201101;
  /* The first byte only says "certificate", the rest is the outcome. */
  fseek(f, 1, SEEK_SET);
  if (!fgets(mode, sizeof mode, f)) mode[0] = 0;
  fclose(f);
  *handle = 77;
  return 0;
}
int EricCloseHandleToCertificate(uint32_t handle) { return handle == 77 ? 0 : 1; }

#define SERVER(code, text) "<EricBearbeiteVorgang><Elster><TransferHeader><TransferTicket>es1234567890</TransferTicket><RC><Rueckgabe><Code>" code "</Code><Text>" text "</Text></Rueckgabe></RC></TransferHeader></Elster></EricBearbeiteVorgang>"

int EricBearbeiteVorgang(const char *xml, const char *kind, uint32_t flags, const Print *print,
                         const Encryption *encryption, Buffer *result, Buffer *response) {
  if (strncmp(kind, "Bilanz_6.", 9) || !strstr(xml, "<Elster ")) return 610001001;
  if (!(flags & 4)) {
    if (flags != 130 || print || encryption) return 610001001;
    if (!strstr(xml, "FEHLER")) return 0;
    put(result, "<EricBearbeiteVorgang><FehlerRegelpruefung><Feldidentifikator>de-gaap-ci:bs.ass</Feldidentifikator><Text>Das Feld ist  falsch.</Text><FachlicheFehlerId>4711</FachlicheFehlerId></FehlerRegelpruefung><Hinweis><Text>Bitte ansehen.</Text></Hinweis></EricBearbeiteVorgang>");
    return 610001002;
  }
  if (flags != 38 || !print || !encryption || print->version != 4 || print->footer ||
      print->callback || encryption->version != 3 || encryption->certificate != 77)
    return 610001001;
  if (strcmp(encryption->pin, "geheim-ä")) return 610201208;
  if (!strcmp(mode, "crash")) raise(SIGSEGV);
  if (!strcmp(mode, "hang")) sleep(60);
  if (!strcmp(mode, "timeout")) return 610101292;
  if (!strcmp(mode, "refused")) { put(response, SERVER("371015213", "Nicht angenommen")); return 610101210; }
  put(response, SERVER("0", "Okay"));
  if (!strcmp(mode, "noprint")) return 610501001;
  FILE *f = fopen(print->pdf, "w");
  if (!f) return 610501001;
  fputs("%PDF-1.4\n% Protokoll\n%%EOF\n", f);
  fclose(f);
  return 0;
}
