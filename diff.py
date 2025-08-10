#!/usr/bin/env python3
# ariza_sayim_tr.py
"""
İki CSV dosyasında mahalle bazında arıza sayımı (Türkçe harf duyarlı)
Kullanım:
    python ariza_sayim_tr.py mahalle_veri.csv maps.csv
Sonuç:
    ariza_sayim.csv (mahalle, veri_sayisi, maps_sayisi, fark, +TOPLAM satırı)
"""

import re, sys, pandas as pd
from pathlib import Path

# --- Türkçe harf -> Latin dönüşüm tablosu -----------------------------------
TR_LATIN = str.maketrans({
    "Ç": "C", "Ğ": "G", "İ": "I", "I": "I", "Ö": "O", "Ş": "S", "Ü": "U",
    "ç": "c", "ğ": "g", "ı": "i", "i": "i", "ö": "o", "ş": "s", "ü": "u",
})

SUFFIX_RE = re.compile(
    r"""\s+(MAH(?:\.)?|MAHALLES[İI]?|MAHALLE|MH(?:\.)?)$""",
    re.IGNORECASE | re.VERBOSE)

def sadeleştir(ad: str) -> str:
    """Ekleri at, büyük harf yap, Türkçe harfleri Latin’e çevir."""
    if not isinstance(ad, str):
        return ad
    ad = SUFFIX_RE.sub("", ad.strip()).translate(TR_LATIN).upper()
    return ad.strip()

def sayim(csv_path: Path, label: str) -> pd.DataFrame:
    df = pd.read_csv(csv_path, dtype=str)
    if "Mahalle" not in df.columns:
        raise ValueError(f"{csv_path} içinde 'Mahalle' sütunu yok.")
    df["Mahalle_norm"] = df["Mahalle"].apply(sadeleştir)
    return (df.groupby("Mahalle_norm", sort=True)
              .size()
              .rename(label)
              .to_frame())

def main(veri_csv: Path, maps_csv: Path):
    veri_cnt = sayim(veri_csv, "veri_sayisi")
    maps_cnt = sayim(maps_csv, "maps_sayisi")

    rapor = veri_cnt.join(maps_cnt, how="outer").fillna(0).astype(int)
    rapor["fark"] = rapor["veri_sayisi"] - rapor["maps_sayisi"]
    rapor = rapor.reset_index().rename(columns={"Mahalle_norm": "Mahalle"})

    # TOPLAM satırı
    toplam = pd.DataFrame({
        "Mahalle": ["TOPLAM"],
        "veri_sayisi": [rapor["veri_sayisi"].sum()],
        "maps_sayisi": [rapor["maps_sayisi"].sum()],
        "fark":        [rapor["fark"].sum()],
    })
    rapor = pd.concat([rapor, toplam], ignore_index=True)

    out = Path("ariza_sayim.csv")
    rapor.to_csv(out, index=False, encoding="utf-8")
    print(f"\n{out} oluşturuldu ({len(rapor)-1} mahalle + TOPLAM):\n")
    print(rapor.to_string(index=False))

if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("Kullanım: python ariza_sayim_tr.py mahalle_veri.csv maps.csv")
    main(Path(sys.argv[1]), Path(sys.argv[2]))
