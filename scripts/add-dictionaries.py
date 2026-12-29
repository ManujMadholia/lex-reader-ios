#!/usr/bin/env python3
"""Puts the law dictionaries into a finished unsigned .ipa (run on your own computer, not in CI).

    python3 scripts/add-dictionaries.py LexReader-unsigned.ipa law_dictionaries.sqlite LexReader-with-dictionaries.ipa

The dictionaries are the owner's own books: never commit the .sqlite or upload the resulting .ipa to GitHub.
Sideloadly signs the app afterwards, so adding a file to the unsigned package is fine.
The same slimmed file goes into the Windows app as resources/law_dictionaries.sqlite (see --db-only).
"""
import os, shutil, sqlite3, sys, tempfile, zipfile


def slim(src, dst):
    """Copy without the indexes neither app uses, compacted, in a mode that opens from a read-only folder."""
    shutil.copyfile(src, dst)
    con = sqlite3.connect(dst)
    con.execute("PRAGMA journal_mode=DELETE")
    con.executescript("DROP INDEX IF EXISTS idx_x_tgt; DROP INDEX IF EXISTS idx_hw; DROP INDEX IF EXISTS idx_local;")
    con.execute("INSERT INTO entries_fts(entries_fts) VALUES('optimize')")
    con.commit()
    con.execute("VACUUM")
    ok = con.execute("PRAGMA integrity_check").fetchone()[0]
    n = con.execute("SELECT count(*) FROM entries").fetchone()[0]
    con.close()
    if ok != "ok" or not n:
        sys.exit(f"dictionary check failed: {ok}, {n} entries")
    print(f"{n} entries, {os.path.getsize(dst) / 1e6:.0f} MB")


def main():
    if len(sys.argv) == 4 and sys.argv[1] == "--db-only":
        return slim(sys.argv[2], sys.argv[3])
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    ipa, db, out = sys.argv[1:]
    with tempfile.TemporaryDirectory() as tmp:
        small = os.path.join(tmp, "law_dictionaries.sqlite")
        slim(db, small)
        shutil.copyfile(ipa, out)
        with zipfile.ZipFile(out, "a", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            app = next(n.split("/")[1] for n in z.namelist() if n.startswith("Payload/") and ".app/" in n)
            name = f"Payload/{app}/law_dictionaries.sqlite"
            if name in z.namelist():
                sys.exit("this .ipa already has the dictionaries")
            z.write(small, name)
    print(f"{out}: {os.path.getsize(out) / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
