# Reads stdin and an input file that was copied into /work.
#   codecage run examples/word-count.py --file examples/data/words.txt --stdin examples/data/words.txt
import sys
from collections import Counter

text = open("words.txt", encoding="utf8").read()
counts = Counter(text.split())
print("stdin bytes:", len(sys.stdin.read()))
for word, n in counts.most_common(3):
    print(word, n)
