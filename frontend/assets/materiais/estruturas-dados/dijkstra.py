"""
Help the Cat — Algoritmo de Dijkstra
Prof. Filipo Novo Mór · Estruturas de Dados

Mesmo algoritmo usado no jogo (versão O(V²), com busca linear pelo menor).
O grafo abaixo é o do MAPA #2026: abra o jogo em
  https://filipomor.com/help-the-cat?mapa=2026
e compare a saída deste programa com o modo PASSO A PASSO.

  A = casinha (onde o gatinho começa)
  H = comida (destino)
  os pesos são as distâncias entre os lugares
"""

INFINITO = float('inf')

# Lista de adjacência: para cada lugar, seus vizinhos e o peso da estradinha.
grafo = {
    'A': {'B': 4, 'C': 1, 'D': 4, 'F': 5},
    'B': {'A': 4, 'F': 5},
    'C': {'A': 1, 'D': 4, 'E': 6},
    'D': {'A': 4, 'C': 4, 'E': 7, 'F': 1},
    'E': {'C': 6, 'D': 7, 'G': 4},
    'F': {'A': 5, 'B': 5, 'D': 1},
    'G': {'E': 4, 'H': 1},
    'H': {'G': 1},
}


def dijkstra(grafo, origem, mostrar_passos=True):
    dist = {v: INFINITO for v in grafo}       # menor distância conhecida até cada vértice
    anterior = {v: None for v in grafo}       # de onde viemos (para montar o caminho)
    fechado = {v: False for v in grafo}       # True = distância já é definitiva
    dist[origem] = 0
    iteracao = 0

    while True:
        # 1) Escolhe o vértice ABERTO com a menor distância (busca linear: O(V))
        u = None
        for v in grafo:
            if not fechado[v] and dist[v] < INFINITO and (u is None or dist[v] < dist[u]):
                u = v
        if u is None:                         # nenhum vértice alcançável aberto: acabou
            break

        fechado[u] = True
        iteracao += 1
        if mostrar_passos:
            print(f"\nIteração {iteracao}: visitando {u} (dist = {dist[u]})")

        # 2) Relaxa as arestas que saem de u
        for v, peso in grafo[u].items():
            if fechado[v]:
                continue
            nova = dist[u] + peso
            if nova < dist[v]:
                if mostrar_passos:
                    print(f"  {u}->{v}: {dist[u]} + {peso} = {nova} < {dist[v]}  -> atualiza")
                dist[v] = nova
                anterior[v] = u
            elif mostrar_passos:
                print(f"  {u}->{v}: {dist[u]} + {peso} = {nova} >= {dist[v]}  -> mantém")

    return dist, anterior


def caminho(anterior, destino):
    """Reconstrói o caminho seguindo os 'anteriores' de trás para frente."""
    passos = []
    v = destino
    while v is not None:
        passos.append(v)
        v = anterior[v]
    return list(reversed(passos))


if __name__ == '__main__':
    origem, destino = 'A', 'H'
    dist, anterior = dijkstra(grafo, origem)

    print("\nVértice | dist | anterior")
    for v in grafo:
        print(f"   {v}    | {dist[v]:>4} |    {anterior[v] or '-'}")

    print(f"\nCaminho mínimo de {origem} até {destino}: {' -> '.join(caminho(anterior, destino))}")
    print(f"Custo total: {dist[destino]}")
