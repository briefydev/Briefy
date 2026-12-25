#include <jni.h>

JNIEXPORT jint JNICALL Java_dev_briefy_builds_MainActivity_answer(JNIEnv *env, jclass type) {
  (void)env;
  (void)type;
  return 42;
}
