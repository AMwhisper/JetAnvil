#include <iostream>

int main() {
  std::cout << "Status: ready";
#ifdef SHOW_VERSION
  std::cout << " (v1)";
#endif
  std::cout << '\n';
}
