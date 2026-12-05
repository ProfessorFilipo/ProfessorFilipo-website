# Help the Cat — jogo do algoritmo de Dijkstra

Jogo didático da disciplina de Estruturas de Dados. O aluno ajuda um gatinho a chegar à comida
pelo caminho de menor custo em um grafo com pesos; um segundo modo mostra o Dijkstra passo a passo.

## Onde fica

| Item | Caminho no repositório | Endereço público |
|---|---|---|
| Jogo (página única) | `frontend/help-the-cat.html` | `https://filipomor.com/help-the-cat` |
| Código em Python | `frontend/assets/materiais/estruturas-dados/dijkstra.py` | `https://filipomor.com/assets/materiais/estruturas-dados/dijkstra.py` |
| Card em Ferramentas | `frontend/ferramentas.html` (seção ESTRUTURAS DE DADOS) | `https://filipomor.com/ferramentas` |
| Card na disciplina | `frontend/data/materials.json` → `estruturas-dados.permanent_resources` (pré-renderizado por `scripts/generate-seo.py`) | `https://filipomor.com/estruturas-dados` |

O jogo é 100% JavaScript, sem bibliotecas: Canvas 2D para o desenho e Web Audio para o som. Não usa o backend.
As fontes Silkscreen e Source Serif 4 vêm do Google Fonts.

## Mapas

- Cada mapa é gerado a partir de um número (semente). O mesmo número gera sempre o mesmo grafo.
- `https://filipomor.com/help-the-cat?mapa=2026` abre o mapa 2026. Sem `?mapa=`, o jogo sorteia um número
  e o mostra na barra de endereço e no painel.
- O gerador cria 8 lugares, liga todos sem estradas se cruzando e só aceita o mapa se a rota ótima tiver
  pelo menos 3 estradas e se "ir sempre pela estrada mais barata" não levar ao ótimo.
- O `dijkstra.py` usa o grafo do mapa 2026, com a mesma ordem de desempate do jogo, para comparar com o
  modo PASSO A PASSO.

## Regras do modo desafio

- Energia inicial = custo da rota ótima (Dijkstra a partir da casinha) + folga de 3.
- Cada estrada gasta energia igual ao seu peso.
- A cada chegada, o jogo compara a energia restante com a menor distância daquele lugar até a comida
  (Dijkstra a partir da comida). Se a energia for menor, a partida termina.
- "Você está indo bem!" aparece quando custo até aqui + menor distância restante = custo ótimo.
- No fim, a rota ótima aparece tracejada em laranja e o caminho do gatinho em azul.

## Comemoração, sons e trilhas

- **Caminho perfeito** (só no modo desafio, quando o custo final é igual ao ótimo, mesmo por outra rota empatada):
  cerca de 4 s com o gatinho pulando e soltando corações vermelhos, 8 foguetes, a faixa "CAMINHO PERFEITO!",
  fanfarra, torcida sintetizada e um miado. A música de fundo pausa e volta ao final.
- **Vitória por rota mais longa:** só o jingle curto de vitória, sem festa.
- **Gatinho sem energia:** jingle de derrota, "Zzz" sobre o gatinho e, depois de ~1,5 s, a trilha triste
  (lá menor, mais lenta, com vibrato) em loop até TENTAR DE NOVO, NOVO MAPA ou troca de modo.
- Todo o som é sintetizado com Web Audio (sem arquivos de áudio) e respeita o botão SOM / tecla M.
- O vermelho dos corações (`#D8343B`) é a única cor fora da paleta do manual de identidade visual.

## Manutenção

- Depois de mudar título ou descrição, rode `python scripts/generate-seo.py` e `python scripts/validate-seo.py`.
- A página está registrada em `scripts/generate-seo.py` (`META`, `DISPLAY_NAMES`, `TOOLS_CHILDREN`, `SITEMAP_PAGES`)
  e o redirecionamento `/help-the-cat.html → /help-the-cat` está em `frontend/_redirects`.
