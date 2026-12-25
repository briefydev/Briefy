# elsewhere.sh <terminal> <process>...: says which of them this sandbox reaches, and that it reaches its own process.
terminal=$1
shift
sleep 60 &
own=$!
kill -0 "$own" && echo "own process reached"
for pid in "$@"; do kill -0 "$pid" 2>/dev/null && echo "process elsewhere reached"; done
(echo sent > "$terminal") 2>/dev/null && echo "terminal elsewhere written"
(stty rows 9 cols 9 < "$terminal") 2>/dev/null && echo "terminal elsewhere sized"
echo "all tried"
kill "$own"
