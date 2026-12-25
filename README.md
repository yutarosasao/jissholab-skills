# 実証ラボの Skills

[実証ラボ](https://jissholab.com) に自分のプロダクトを載せる開発者のための Agent Skills です。Claude Code や Codex などの AI エージェントに入れて、手元のリポジトリで使います。

| Skill | できること | 頼み方の例 |
| --- | --- | --- |
| `register-product` | 掲載の下書きを作る。公開・価格の決定・規約への同意はしない | 「実証ラボに載せる下書きを作って」 |
| `integrate-jissholab` | 参加コードの入力欄と、サーバーでの確認を足す。変更は差分で見せてから書く | 「参加コードを使えるようにして」 |
| `check-code-setup` | コードを入れる場所があるか、サーバーで割引が当たるかを調べる | 「参加コードの設定を確認して」 |
| `check-security` | 鍵の置き忘れ、`.env` の扱い、依存関係、認可などを点検する | 「公開前にセキュリティを点検して」 |

点検の結果は、その日時に見つかった候補の一覧です。安全の証明ではありません。確かめていない項目は「確かめていない」と出します。

## 入れ方

点検のスクリプトには Node.js 22 以上が要ります。`npx skills` を使う場合は、その CLI が求める版（22.20 以上）にしてください。

### Claude Code（プラグイン）

Skills と MCP の接続が一緒に入ります。

```bash
claude plugin marketplace add yutarosasao/jissholab-skills
claude plugin install jissholab@jissholab
```

### そのほかのエージェント

```bash
npx skills add yutarosasao/jissholab-skills
```

1 本だけ入れるときは `--skill check-security` のように付けます。この方法では MCP の接続は入りません。

## MCP の接続（任意）

サイトは公開の準備中です。公開までは MCP につながりません。Skill とスクリプトは、つながなくても使えます。

つながなくても、4 本とも手元の報告や下書きのファイルまで使えます。つなぐと、下書きの保存、点検の結果の記録、テストコードの発行ができます。

1. 実証ラボにログインし、「点検と AI 連携」の画面（`/app/provider/checks`）で MCP のトークンを発行します。
2. 環境変数 `JISSHOLAB_MCP_TOKEN` に入れてから、エージェントを起動します。

トークンをファイルに書いてコミットしたり、会話に貼ったりしないでください。

プラグイン以外で使うときは、エージェントの MCP の設定に次を足します。

- URL：`https://jissholab.com/mcp`（HTTP）
- ヘッダー：`Authorization: Bearer <トークン>`

## 送るもの・送らないもの

| 場面 | 送るもの |
| --- | --- |
| 同梱のスクリプト | 何も送らない |
| 点検の結果の記録（MCP。同意したときだけ） | 掲載の ID、報告の ID、Skill の版、区分、項目の ID・合否・件数 |
| 掲載の下書きの保存（MCP。同意したときだけ） | 確かめた掲載の項目 |
| 依存関係の点検（同意したときだけ） | パッケージの名前と版を、npm などのレジストリへ |

ソースコード、ファイル名、行番号、鍵、参加コードは、点検の結果に含めて実証ラボへ送りません。スクリプトは `.env` の中身を読まず、見つけた鍵の値も出力しません。

AI エージェント自体は、読んだ内容をその提供元へ送ります。扱いは、使っているエージェントの設定と規約を確かめてください。

## 更新

```bash
# Claude Code
claude plugin marketplace update jissholab
claude plugin update jissholab@jissholab

# npx skills で入れた場合
npx skills update
```

## 消し方

```bash
# Claude Code
claude plugin uninstall jissholab@jissholab
claude plugin marketplace remove jissholab

# npx skills で入れた場合
npx skills remove register-product integrate-jissholab check-code-setup check-security
```

MCP のトークンは、「点検と AI 連携」の画面で失効させてください。

## スクリプトだけを使う

```bash
node skills/check-security/scripts/scan.mjs <フォルダ>
node skills/check-code-setup/scripts/find-code-entry.mjs <フォルダ>
```

結果は JSON です。テストは `node --test tests/*.test.mjs` で動きます。

## English summary

Agent Skills for developers who list a product on Jissho Lab (実証ラボ), a Japanese site that connects new products with their first users.

- `register-product` drafts a listing. It does not publish, set prices, or accept terms.
- `integrate-jissholab` adds a participation code field and the server-side check.
- `check-code-setup` looks for the place where users enter a code and how the discount is applied.
- `check-security` looks for common problems and lists what was not checked. It is not proof of security.

Install with `claude plugin marketplace add yutarosasao/jissholab-skills` and `claude plugin install jissholab@jissholab`, or with `npx skills add yutarosasao/jissholab-skills`. The bundled scripts need Node.js 22 or later, have no dependencies, and use no network. The site has not launched yet, so the MCP server is not reachable for now. It is optional; it reads its token from `JISSHOLAB_MCP_TOKEN`. Reports contain only item IDs, statuses, and counts, and are sent only after you agree.

## ライセンス

[MIT](LICENSE)
