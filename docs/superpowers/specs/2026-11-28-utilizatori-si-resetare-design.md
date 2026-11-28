# Utilizatori și resetare: design

Data: 2026-11-28. Se adaugă la aplicația existentă (`2026-11-25-antrenor-tv-design.md`, `2026-11-25-sunet-si-muzica-design.md`).

## 1. Ce și de ce

- **Mai mulți oameni folosesc același televizor.** Fiecare alege cine se antrenează **fără parolă** și are **propriul progres**: istoric, metode de progres, alternanța A/B și regula primelor două săptămâni.
- **Toți urmează același program** (A/B, aceleași exerciții și ținte). Programe diferite pe utilizator **nu** intră.
- **Utilizatorul a testat aplicația** și vrea să șteargă antrenamentele de test, ca să înceapă curat: un **buton de resetare** pe utilizator.

## 2. Obiective, non-obiective, anti-obiective

**Obiective**
- **Pornirea:** la pornire, ecranul „Cine se antrenează azi?” (doar dacă există cel puțin 2 utilizatori). Cu un singur utilizator se intră direct.
- **Gestionarea utilizatorilor:** adaugi, redenumești și ștergi utilizatori de pe televizor, cu cursorul telecomenzii și tastatura de pe ecran a televizorului.
- **Resetarea:** golește tot istoricul unui singur utilizator, pe server și pe televizor, după o confirmare explicită.
- **Istoricul existent** se păstrează și devine al primului utilizator, creat la prima pornire după actualizare („Cum te cheamă?”).
- **Pagina de istoric de pe telefon** are o listă de utilizatori.

**Non-obiective:** parole, programe diferite pe utilizator, poze sau avatare, statistici comparative între utilizatori, refacerea istoricului șters din aplicație. Recuperarea se face manual, din copia de siguranță de pe hosting.

**Anti-obiective**
- **Resetarea sau ștergerea atinge alt utilizator** decât cel ales.
- **Datele resetate reapar,** pentru că televizorul le retrimite din copia locală sau din coada de trimis.
- **Istoricul actual se pierde** la actualizare.
- **Ștergerea pornește dintr-o singură apăsare accidentală** de OK. Confirmarea apare pe un ecran separat, iar butonul de confirmare **nu** e cel selectat implicit.

## 3. Constrângeri

- **Browserul LG** trimite clicuri, nu taste: totul trebuie să meargă cu cursorul (vezi reparația din 2026-11-28). Tastele rămân și ele funcționale.
- **Numele** se scriu într-un `<input>`. Browserul LG își deschide tastatura proprie de pe ecran la focus.
- **Backend:** același `api.php` (PHP 7.4+), cu aceeași cheie secretă și aceeași scriere atomică sub blocare (`flock`, fișier temporar + `rename`).
- **Restul constrângerilor** rămân cele din designurile anterioare.

## 4. Abordări (alese în conversație)

| | Variantă | Plusuri | Minusuri |
|---|---|---|---|
| **1** | **Câte un fișier de istoric pentru fiecare utilizator + o listă de utilizatori** | Date separate; resetarea poate atinge doar un fișier; migrare simplă | Schimbări mai mari în API și în salvare |
| 2 | Un singur fișier, cu `userId` pe fiecare înregistrare | Mai puține schimbări | Resetarea filtrează un fișier comun (risc); fișierul crește |

**Ales de utilizator: 1.**

## 5. Date

### Pe server
- `data/users.json`: `{ "users": [ { "id": "u-…", "name": "Cristian", "createdAt": ISO } ] }`
- `data/users/<id>.json`: același format ca `history.json` de acum (`workouts`, `sets`, `state`), plus `gen` (număr întreg, pornește de la 1). La fiecare resetare crește cu 1 (*decizia mea*, vezi §6).
- Copii de siguranță:
  - la resetare: `data/backup/<id>-<YYYYmmdd-HHMMSS>.json`;
  - la ștergerea utilizatorului: `data/backup/<id>-deleted-<…>.json`.
  - Se păstrează ultimele 10 pe utilizator (*decizia mea*).
- `id`: generat pe televizor (`AT.store.newId()` cu prefixul `u-`), validat pe server cu `^[a-z0-9-]{3,40}$`.

### Pe televizor (`localStorage`)
- `at.users`: copia listei de utilizatori.
- `at.lastUser`: id-ul ultimului utilizator ales.
- Pe utilizator: `at.u.<id>.history` și `at.u.<id>.outbox`. Înlocuiesc `at.history` și `at.outbox`.
- `at.music` (volumul) rămâne comun.

### Reguli pentru nume
- Lungime: 1–20 caractere, după eliminarea spațiilor de la capete.
- Unice, fără a ține cont de litere mari sau mici.
- Cel mult **8 utilizatori** (*decizia mea*).
- Mesaje de eroare:
  - `Scrie un nume.`
  - `Există deja un utilizator cu numele ăsta.`
  - `Poți avea cel mult 8 utilizatori.`

## 6. API (`api.php`)

Toate cererile cer cheia, ca acum.

| Cerere | Ce face |
|---|---|
| `GET ?action=users` | `{ok, users, legacy: bool}`. Fiecare utilizator are și `last: {type, startedAt} \| null`, ultimul antrenament terminat, calculat pe server. `legacy` e true dacă există `data/history.json` și nu există încă `users.json` |
| `GET ?action=all&user=<id>` | istoricul acelui utilizator, cu `gen` (404 `unknown_user` dacă nu există) |
| `POST {secret, user, gen, ops}` | ca acum, dar scrie în fișierul utilizatorului (404 dacă nu există). Dacă `gen` diferă de cel de pe server, răspunde 409 `stale` și nu scrie nimic |
| `POST {secret, action:'addUser', user:{id,name}, adoptLegacy?:true}` | adaugă utilizatorul. Cu `adoptLegacy`, mută `data/history.json` în `data/users/<id>.json` |
| `POST {secret, action:'renameUser', user:{id,name}}` | redenumește |
| `POST {secret, action:'resetUser', user:{id}}` | copie de siguranță, apoi fișier gol |
| `POST {secret, action:'deleteUser', user:{id}}` | copie de siguranță, apoi scoate utilizatorul din listă și îi șterge fișierul |

- **Validarea numelor** (§5) se face pe server. Erorile au forma `{ok:false, error:'name_taken'|'name_empty'|'too_many'|'unknown_user'}`, cu status 400 sau 404.
- **De ce `gen`:** după o resetare, orice copie veche de pe alt dispozitiv (alt browser, un tab rămas deschis) ar retrimite seriile șterse. Cu `gen`, serverul le refuză (409). Clientul care primește 409 își golește coada pentru acel utilizator și își reîncarcă istoricul de pe server (*decizia mea*: nu știm sigur că doar televizorul scrie, iar protecția costă puțin).
- **Compatibilitate:** `GET ?action=all` fără `user` și `POST` fără `user` primesc 400 `user_required` după migrare. Înainte de migrare merg ca acum, ca un televizor cu versiunea veche să nu strice nimic până se reîncarcă pagina (*decizia mea*).
- **Ordinea la scriere:** `users.json` și fișierul utilizatorului se scriu sub aceeași blocare.

## 7. Comportament pe televizor

**Pornire**
1. Se încarcă lista de utilizatori de pe server. Dacă serverul nu răspunde în 5 s, se folosește `at.users`.
2. **Migrare:** `legacy: true` și niciun utilizator → ecranul „Cum te cheamă?”. La salvare se trimite `addUser` cu `adoptLegacy:true`, iar copia locală veche (`at.history`, `at.outbox`) se mută la `at.u.<id>.*`.
3. **Niciun utilizator și fără date vechi** → același ecran.
4. **Un utilizator** → direct pe ecranul de pornire al acestuia.
5. **Cel puțin doi** → „Cine se antrenează azi?”: câte un buton mare pe utilizator, ordonate după ultimul antrenament (cel mai recent primul, cu sub-text „ultimul: miercuri, A” sau „încă niciun antrenament”), plus butonul „+ Utilizator nou”. Butonul cu `at.lastUser` e selectat implicit.

**Ecranul de pornire** primește:
- sus, numele utilizatorului și „schimbă”, care duce la alegerea utilizatorului;
- un buton mic „Setări”.

**Setări** (pentru utilizatorul curent): „Redenumește”, „Resetează antrenamentele”, „Șterge utilizatorul”, „Înapoi”.
- **Resetare:** ecran de confirmare cu textul `Se șterg toate cele N antrenamente și M serii ale lui <Nume>. Nu se poate anula.`, cu butoanele „Renunță” (selectat implicit) și „Da, șterge tot”. Clicul în afara butoanelor nu face nimic pe acest ecran. Apoi, **în această ordine** (*decizia mea*):
  1. se oprește trimiterea pentru acel utilizator (se așteaptă o trimitere în curs);
  2. se cere `resetUser` pe server;
  3. **doar dacă serverul confirmă,** se golesc copia locală și coada de trimis și se ia noul `gen`;
  4. se revine pe ecranul de pornire, cu „Antrenamentul A” și „Săptămâna 1”.
  Dacă serverul nu confirmă, nu se schimbă nimic și apare mesajul de conexiune.
- **Ștergerea utilizatorului:** aceeași confirmare, cu textul `Se șterge utilizatorul <Nume> și tot istoricul lui. Nu se poate anula.` Apoi revii la alegerea utilizatorului.
- **Fără conexiune:** adăugarea, redenumirea, resetarea și ștergerea cer serverul. Fără răspuns, nu se schimbă nimic și apare `Fără conexiune la server. Încearcă din nou.` (*decizia mea*: altfel un televizor offline ar putea să rămână nesincronizat). Antrenamentele merg în continuare și fără conexiune, ca acum.

**Date vechi pe alt dispozitiv:** un browser care are încă `at.history`/`at.outbox` vechi, dar găsește pe server utilizatori deja creați (migrarea s-a făcut de pe televizor), își șterge copia veche fără s-o trimită (*decizia mea*: datele vechi sunt deja pe server, la primul utilizator, iar alt dispozitiv n-ar avea cui să le dea).

**Prima pornire fără conexiune:** ecranul „Cum te cheamă?” are nevoie de server. Până revine conexiunea, apare `Fără conexiune la server. Încearcă din nou.` și nu se poate începe un antrenament (*decizia mea*: se întâmplă o singură dată, la actualizare; un utilizator creat doar local ar complica mult sincronizarea).

**Antrenamentul** (sesiunea, sunetul, progresul) rămâne neschimbat, doar că lucrează pe istoricul utilizatorului curent. Repornirea la miezul nopții păstrează utilizatorul curent.

## 8. Pagina de istoric pe telefon

- După cheie, o listă de utilizatori (`GET action=users`). Ultimul ales se ține minte (`at.phoneUser`).
- Afișează istoricul celui ales, ca acum.
- Dacă migrarea nu s-a făcut încă: `Deschide aplicația pe televizor o dată ca să termini actualizarea.`

## 9. Ce rămâne la constructor
- Unde stă codul pentru ecranele de utilizatori: un modul nou sau o extensie a sesiunii. Logica de alegere (cine e implicit, sortarea, validarea numelor) trebuie să fie funcții pure, testabile.
- Aspectul exact al ecranelor noi, în stilul celor existente.
- Testele: unit pentru funcțiile pure și API, e2e pentru migrare, alegerea utilizatorului, resetare (inclusiv cazul cu coadă de trimis neplecată) și lucrul doar cu cursorul.
