# マスターデータ

互換API（[compat-api.md](compat-api.md)）が配信する地図・判定用
マスターデータの運用。既知データセットは19種（静的17種＋実行時
取得2種）で、定義は `packages/server/src/compat-master-data.ts`
が正。

## 考え方

- データ自体はリポジトリに入れない。静的分は運用者が
  `ATLAS_MASTER_DIR` に `<name>.json` を置く（ライセンスは運用者
  責任。各ファイルの `source` / `license` フィールドが出典の正）。
- 公式ソースから実行時に取り直せるものは同梱せず実行時取得する。
- 既知集合にないファイルは配信しない。必要なデータセットを
  増やす場合は、用途とライセンスを確認したうえで既知集合へ
  追加してから配置する。

## 内訳

| 区分 | 件数 | 内容 |
|---|---|---|
| 静的（運用者配置） | 17 | stations / station-prefs / tsunami-stations / tsunami-zones / coastline / eew-polygons / volcanoes / rivers / municipalities / primary-areas / municipality-polygons / prefectures / world-countries / world-regions / taiwan-admin / marine-areas / aegis-boundaries（内部専用） |
| 実行時取得 | 2 | amedas（気象庁観測所表を日次取得）/ forecast-compare（気象庁＋Open-Meteoを30分集約） |

`aegis-boundaries` は既存クライアント契約上の識別子であり、
互換のためそのまま保持している（compat-api.md 参照）。内部専用
データセットは、クライアントのマスター許可リストに明示された
場合のみ配信される。

## 配置手順

入力ディレクトリに用意した静的データセットを、検証しながら
`ATLAS_MASTER_DIR` へ配置する補助スクリプトがある。

```sh
# dry-run（既定）: 既知17種の有無・JSON妥当性と、未知ファイル一覧を出す
npm run install-master-data -- --from <入力Dir> --to <ATLAS_MASTER_DIR>
# 実行（既存ファイルは上書きしない。上書きは --force）
npm run install-master-data -- --from <入力Dir> --to <ATLAS_MASTER_DIR> --apply
```

未知ファイルはコピーされない。壊れた JSON は配置されず報告される。

## 参考: 静的データセットの規模

形状と容量の目安（運用者が用意するファイルにより異なる）。

| name | 容量 | 件数 |
|---|---|---|
| stations | 354KB | 4,361観測点 |
| station-prefs | 110KB | 観測点→都道府県 |
| tsunami-stations | 24KB | 239観測点 |
| tsunami-zones | 7KB | 66予報区 |
| coastline | 234KB | 66予報区 |
| eew-polygons | 2.3MB | 細分区域ポリゴン |
| volcanoes | 20KB | 111火山 |
| rivers | 8.5MB | 河川ライン |
| amedas | 188KB | 実行時取得 |

出典は各ファイル内 `source` に記録する（気象庁、国土数値情報
N03 等）。再配布可否は出典ごとに異なるため、公開リポジトリへの
同梱はせず運用者配置とする。市区町村境界については ATLAS 本体が
国土数値情報 N03 2025（CC BY 4.0）の簡略化派生物を同梱済みで、
震度分布図はそちらを使う。
