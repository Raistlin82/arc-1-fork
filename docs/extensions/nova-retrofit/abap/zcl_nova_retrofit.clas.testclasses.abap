"! ABAP Unit tests of the namespace rule and request-number check (no database, no TMS call).
CLASS ltc_classify DEFINITION FINAL FOR TESTING RISK LEVEL HARMLESS DURATION SHORT.
  PRIVATE SECTION.
    DATA mt_namespaces TYPE zcl_nova_retrofit=>ty_namespaces.
    METHODS setup.
    METHODS customer_objects_allowed FOR TESTING.
    METHODS sap_objects_refused FOR TESTING.
    METHODS notes_refused FOR TESTING.
    METHODS table_contents FOR TESTING.
    METHODS request_numbers FOR TESTING.
    METHODS function_groups FOR TESTING.
ENDCLASS.


CLASS ltc_classify IMPLEMENTATION.

  METHOD setup.
    mt_namespaces = VALUE #( ( '/ACME/' ) ).
  ENDMETHOD.

  METHOD customer_objects_allowed.
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'R3TR' iv_type = 'PROG' iv_name = 'ZPRICING'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `allowed` ).
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'LIMU' iv_type = 'METH'
                                         iv_name = 'ZCL_X                         RUN'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `allowed` ).
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'R3TR' iv_type = 'CLAS' iv_name = '/ACME/CL_X'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `allowed` ).
  ENDMETHOD.

  METHOD sap_objects_refused.
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'R3TR' iv_type = 'PROG' iv_name = 'SAPMV45A'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `sap_object` ).
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'R3TR' iv_type = 'CLAS' iv_name = '/SAPAPO/CL_X'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `sap_object` ).
  ENDMETHOD.

  METHOD notes_refused.
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'R3TR' iv_type = 'NOTE' iv_name = '0002267308'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `sap_note` ).
  ENDMETHOD.

  METHOD table_contents.
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'R3TR' iv_type = 'TABU' iv_name = 'T001W'
                                         iv_request_type = 'W' it_namespaces = mt_namespaces )
      exp = `allowed` ).
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'R3TR' iv_type = 'TABU' iv_name = 'T001W'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `sap_object` ).
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'R3TR' iv_type = 'TABU' iv_name = 'AGR_USERS'
                                         iv_request_type = 'W' it_namespaces = mt_namespaces )
      exp = `sensitive_table` ).
  ENDMETHOD.

  METHOD function_groups.
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'LIMU' iv_type = 'REPS' iv_name = 'LZFOOU01'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `allowed` ).
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'R3TR' iv_type = 'PROG' iv_name = 'SAPMZFOO'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `allowed` ).
    cl_abap_unit_assert=>assert_equals(
      act = zcl_nova_retrofit=>classify( iv_pgmid = 'LIMU' iv_type = 'REPS' iv_name = 'LSVIMU01'
                                         iv_request_type = 'K' it_namespaces = mt_namespaces )
      exp = `sap_object` ).
  ENDMETHOD.

  METHOD request_numbers.
    cl_abap_unit_assert=>assert_true( zcl_nova_retrofit=>is_request_number( 'ECCK900123' ) ).
    cl_abap_unit_assert=>assert_false( zcl_nova_retrofit=>is_request_number( 'ECCK90012' ) ).
    cl_abap_unit_assert=>assert_false( zcl_nova_retrofit=>is_request_number( `ECCK900123' OR 1=1` ) ).
  ENDMETHOD.

ENDCLASS.
