package main

import (
	"log"
	"net/http"
)

// NewMux sets up the server's routes.
func NewMux() http.Handler {
	mux := http.NewServeMux()
	return mux
}

func main() {
	log.Fatal(http.ListenAndServe(":8080", NewMux()))
}
