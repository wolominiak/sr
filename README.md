# Portal wideo z feedów

Filmy z wielu feedów, kategorie tworzone automatycznie, panel po polsku, strona po angielsku.
Node.js, Express i SQLite. Filmy odtwarza player dostawcy, na serwerze nie ma plików wideo.

## Uruchomienie na VPS (Ubuntu 24.04)

1. W DNS domeny ustaw rekordy A dla `@` i `www` na adres IP serwera.
2. Zaloguj się na serwer przez SSH i zainstaluj Dockera:

   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
3. Pobierz kod. Przy prywatnym repo GitHub poprosi o login i token:

   ```bash
   git clone https://github.com/wolominiak/sr.git && cd sr
   cp .env.example .env && nano .env
   ```
4. Uruchom:

   ```bash
   docker compose up -d --build
   ```
5. Wejdź na `https://twojadomena.com/admin`. Certyfikat HTTPS tworzy się sam.

Serwer z 1 GB RAM potrzebuje pliku swap:
`fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab`

## Pierwsze kroki w panelu

1. **Feedy**: wklej linki, jeden w wierszu. Import rusza od razu, potem powtarza się co wybrany czas.
2. Otwórz feed i kliknij **Pobierz podgląd feedu**. Sprawdź, czy tytuł, embed, kategorie i tagi trafiły do właściwych kolumn.
3. Dodaj ten sam feed ze statusem **Deleted** i rodzajem **Lista usuniętych filmów**. Filmy skasowane u dostawcy znikną też u Ciebie.
4. **Kategorie**: odblokuj te, na które masz dokumenty.
5. **Filmy**: zatwierdź czekające albo ustaw feed na publikację od razu.
6. **Ustawienia**: e-mail, zablokowane kraje, reklamy, strony prawne.
7. **Pulpit**: kliknij **Opublikuj portal**. Do tego czasu stronę widzisz tylko Ty.

## Jak działa import

- Formaty: CSV, JSON, XML, do 80 MB na feed. Separator i kolumny są rozpoznawane same, można je poprawić ręcznie.
- Linki TubeCorporate (`/admin/feeds/`): kolumny ID, tytuł, kategorie, tagi, czas, miniatura i embed dodają się same. Zablokowane kategorie są usuwane z zapytania.
- Film bez kategorii zawsze czeka na akceptację.
- `{last_id}` w linku zamienia się na najwyższe pobrane ID, np. w parametrze "ID greater than".
- Ten sam film z dwóch feedów jest dodawany raz.
- Player jest przyjmowany tylko z domen zapisanych przy feedzie.
- Film usunięty w panelu lub u dostawcy nie wraca przy następnym imporcie.

## Wygląd

- Działy Straight, Gay i Trans tworzą się z nazw kategorii dostawcy. Wybór zapamiętuje się w przeglądarce odwiedzającego.
- "Trending this week" pojawia się, gdy co najmniej 6 filmów ma wyświetlenia z ostatnich 7 dni.
- Nazwę i hasło zmienisz w Ustawieniach, kolory na początku pliku `public/site.css` (`:root`), znak w `src/icons.js`.

## SEO

- Mapa: `/sitemap.xml`, po 10 000 filmów w pliku, z danymi wideo. Filmy mają dane strukturalne VideoObject.
- Opis kategorii tworzy się z jej danych. Własny wpiszesz w zakładce Kategorie.
- Kod Google Search Console i Bing wklejasz w Ustawieniach.
- Robot Google i Bing, potwierdzony przez DNS, widzi stronę bez pytania o wiek i bez reklam.

## Zasady treści

- Słowa i kategorie o braku zgody, ukrytej kamerze i niepełnoletności są odrzucane zawsze (`src/rules.js`). Przy każdym starcie te same zasady ukrywają pasujące filmy, które są już w bazie.
- Kategorie o podwyższonym ryzyku (Celebrity, Public, AI) są zablokowane na start. Można je odblokować.
- Filtr czyta tytuły, tagi i kategorie. Nie ogląda filmów, więc nie zastępuje ręcznej kontroli.
- Zgłoszenie dotyczące zgody, wieku, prawa lub praw autorskich od razu ukrywa film.
- Potwierdzenie "I am 18 or older" nie jest weryfikacją wieku. Kraje, które jej wymagają, są domyślnie zablokowane.

## Cloudflare

Ustaw `CLOUDFLARE=1` tylko przy włączonym proxy i ogranicz w firewallu porty 80 i 443 do adresów Cloudflare.
Blokada stanów USA wymaga też reguły Managed Transforms "Add visitor location headers".

## Aktualizacja i kopia

```bash
git pull && docker compose up -d --build
docker compose exec portal node -e "require('better-sqlite3')('/app/data/portal.db').backup('/app/data/kopia.db')"
docker compose cp portal:/app/data/kopia.db ./kopia.db
```

## Praca lokalna

```bash
npm install && npm test
ADMIN_PASSWORD=dlugie-haslo-testowe npm start
```
