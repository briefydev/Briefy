from sort_lines import sort_lines


def check_sorts_ascending():
    assert sort_lines(["b", "a", "c"]) == ["a", "b", "c"]
