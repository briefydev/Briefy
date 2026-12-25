"""Work shared between processes, whose queue and locks are named semaphores."""
import multiprocessing


def square(n):
    return n * n


if __name__ == "__main__":
    with multiprocessing.Pool(2) as pool:
        assert pool.map(square, [1, 2, 3]) == [1, 4, 9]
    print("the processes shared their work")
